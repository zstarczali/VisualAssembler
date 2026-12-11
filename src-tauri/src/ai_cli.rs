//! AI assistant provider "claude-cli": the user's own Claude Code CLI, with its own sign-in (no API key here).
//! VA keeps one `claude -p` process per conversation and talks stream-json with it. The CLI runs the agent loop,
//! but VA's tools stay in the frontend: they are offered as an MCP server over the same pipe ("sdk" server,
//! `mcp_message` control requests). A turn returns to the frontend when the model's message ends in tool calls;
//! the CLI's pending `tools/call` requests are answered with the results the next `ai_chat` brings.
//! The CLI's own tools, settings, MCP servers and CLAUDE.md files are switched off.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::ai::{anthropic_user_block, AnthropicStream};

pub(crate) const PROVIDER: &str = "claude-cli";
const TOOL_PREFIX: &str = "mcp__va__";
const TRANSCRIPT_MAX: usize = 200_000;
const TRANSCRIPT_RESULT_MAX: usize = 4_000;

// ── the executable ───────────────────────────────────────────────────────────

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// The folders to look in besides PATH (a macOS app started from Finder has a minimal PATH).
fn common_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(h) = home() {
        dirs.push(h.join(".local").join("bin"));
        dirs.push(h.join(".claude").join("local"));
        dirs.push(h.join(".npm-global").join("bin"));
    }
    if cfg!(windows) {
        if let Some(a) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(a).join("npm"));
        }
    } else {
        dirs.push("/opt/homebrew/bin".into());
        dirs.push("/usr/local/bin".into());
    }
    dirs
}

/// The path set in the settings if it exists, else the installed `claude`.
pub(crate) fn find(custom: &str) -> Option<PathBuf> {
    let custom = custom.trim();
    if !custom.is_empty() && Path::new(custom).is_file() {
        return Some(custom.into());
    }
    let names: &[&str] = if cfg!(windows) { &["claude.exe", "claude.cmd"] } else { &["claude"] };
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|d| !d.as_os_str().is_empty())
        .chain(common_dirs())
        .flat_map(|d| names.iter().map(move |n| d.join(n)))
        .find(|p| p.is_file())
}

// ── the process ──────────────────────────────────────────────────────────────

pub(crate) struct Session {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<Value>,
    stderr: Arc<Mutex<String>>,
    id: String,
    turn: u64,
    model: String,
    effort: String,
    system: String,
    tools: Vec<Value>,
    models: Vec<String>,
    // tools/call requests waiting for the frontend: tool_use id → (control request id, JSON-RPC id)
    pending: HashMap<String, (Value, Value)>,
    // results whose tools/call has not arrived yet
    results: HashMap<String, Value>,
    // the last turn ended in tool calls
    awaiting: bool,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stdin = None;
        // npm's claude.cmd: the real process is a child of cmd.exe
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill")
                .args(["/F", "/T", "/PID", &self.child.id().to_string()])
                .creation_flags(0x08000000)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(crate) struct Config {
    pub exe: PathBuf,
    pub dir: PathBuf,
    pub model: String,
    pub effort: String,
}

/// The one live conversation.
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

impl Session {
    fn start(cfg: &Config, system: &str, tools: &[Value], cancelled: &dyn Fn() -> bool) -> Result<Session, String> {
        std::fs::create_dir_all(&cfg.dir).map_err(|e| e.to_string())?;
        let write = |name: &str, text: &str| std::fs::write(cfg.dir.join(name), text).map_err(|e| e.to_string());
        write("system.md", if system.is_empty() { "You are a helpful assistant." } else { system })?;
        write("mcp.json", &json!({ "mcpServers": { "va": { "type": "sdk", "name": "va" } } }).to_string())?;
        write("settings.json", &json!({ "showThinkingSummaries": true }).to_string())?;

        let mut cmd = Command::new(&cfg.exe);
        cmd.current_dir(&cfg.dir)
            .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
            .args(["--system-prompt-file", "system.md", "--mcp-config", "mcp.json", "--strict-mcp-config", "--settings", "settings.json"])
            .args(["--tools", "", "--setting-sources", "", "--allowedTools", "mcp__va", "--no-session-persistence", "--disable-slash-commands"]);
        if !cfg.model.is_empty() {
            cmd.args(["--model", &cfg.model]);
        }
        if !cfg.effort.is_empty() {
            cmd.args(["--effort", &cfg.effort]);
        }
        // the CLI (and the node npm's version needs) may be outside a GUI app's PATH
        let mut dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
        dirs.extend(cfg.exe.parent().map(Path::to_path_buf));
        dirs.extend(common_dirs());
        if let Ok(path) = std::env::join_paths(dirs) {
            cmd.env("PATH", path);
        }
        cmd.env("ENABLE_TOOL_SEARCH", "false")
            // a tool call waits for the user's approval as long as it takes
            .env("MCP_TOOL_TIMEOUT", "86400000")
            .env("CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK", "1")
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env_remove("CLAUDE_CODE_CHILD_SESSION")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| format!("{}: {e}", cfg.exe.display()))?;
        let stdin = child.stdin.take();
        let (tx, rx) = channel();
        if let Some(out) = child.stdout.take() {
            std::thread::spawn(move || {
                for line in BufReader::new(out).split(b'\n').map_while(Result::ok) {
                    if let Ok(v) = serde_json::from_slice::<Value>(&line) {
                        if tx.send(v).is_err() {
                            break;
                        }
                    }
                }
            });
        }
        let stderr = Arc::new(Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let log = stderr.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 2048];
                while let Ok(n) = err.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    if let Ok(mut s) = log.lock() {
                        s.push_str(&String::from_utf8_lossy(&buf[..n]));
                        let kept = tail(&s, 2000).to_string();
                        *s = kept;
                    }
                }
            });
        }
        let mut s = Session {
            child,
            stdin,
            rx,
            stderr,
            id: new_id(),
            turn: 0,
            model: cfg.model.clone(),
            effort: cfg.effort.clone(),
            system: system.to_string(),
            tools: tools.to_vec(),
            models: Vec::new(),
            pending: HashMap::new(),
            results: HashMap::new(),
            awaiting: false,
        };
        s.send(&json!({ "type": "control_request", "request_id": "init", "request": { "subtype": "initialize", "hooks": null } }))?;
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            if Instant::now() > until {
                return Err("The Claude Code CLI did not start in 60 seconds.".into());
            }
            let Some(v) = s.recv(cancelled)? else { continue };
            match v["type"].as_str().unwrap_or("") {
                "control_request" => s.control(&v)?,
                "control_response" if v["response"]["request_id"] == "init" => {
                    if v["response"]["subtype"] != "success" {
                        return Err(v["response"]["error"].as_str().unwrap_or("initialize").to_string());
                    }
                    s.models = v["response"]["response"]["models"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|m| m["value"].as_str())
                        .filter(|m| *m != "default")
                        .map(str::to_string)
                        .collect();
                    return Ok(s);
                }
                "result" => return Err(result_error(&v)),
                _ => {}
            }
        }
    }

    fn send(&mut self, v: &Value) -> Result<(), String> {
        let ok = match self.stdin.as_mut() {
            Some(w) => w.write_all(format!("{v}\n").as_bytes()).and_then(|_| w.flush()).is_ok(),
            None => false,
        };
        if ok { Ok(()) } else { Err(self.exit_error()) }
    }

    /// The next message; None = nothing yet.
    fn recv(&mut self, cancelled: &dyn Fn() -> bool) -> Result<Option<Value>, String> {
        if cancelled() {
            return Err("cancelled".into());
        }
        match self.rx.recv_timeout(Duration::from_millis(100)) {
            Ok(v) => Ok(Some(v)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err(self.exit_error()),
        }
    }

    fn exit_error(&mut self) -> String {
        // the stderr reader may be a moment behind the closed pipe
        std::thread::sleep(Duration::from_millis(100));
        let text = self.stderr.lock().map(|s| s.trim().to_string()).unwrap_or_default();
        known_error(if text.is_empty() { "The Claude Code CLI stopped unexpectedly.".into() } else { text })
    }

    fn respond(&mut self, request_id: &Value, response: Value) -> Result<(), String> {
        self.send(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": request_id, "response": response } }))
    }

    fn mcp_reply(&mut self, request_id: &Value, rpc_id: &Value, result: Value) -> Result<(), String> {
        let id = if rpc_id.is_null() { json!(0) } else { rpc_id.clone() };
        self.respond(request_id, json!({ "mcp_response": { "jsonrpc": "2.0", "id": id, "result": result } }))
    }

    /// A request of the CLI: the MCP server side of VA's tools.
    fn control(&mut self, v: &Value) -> Result<(), String> {
        let request_id = v["request_id"].clone();
        let req = &v["request"];
        match req["subtype"].as_str().unwrap_or("") {
            "mcp_message" => {}
            "can_use_tool" => return self.respond(&request_id, json!({ "behavior": "deny", "message": "Only the Visual Assembler tools are available." })),
            other => {
                return self.send(&json!({ "type": "control_response", "response": { "subtype": "error", "request_id": request_id, "error": format!("unsupported: {other}") } }));
            }
        }
        let m = &req["message"];
        let rpc = m["id"].clone();
        match m["method"].as_str().unwrap_or("") {
            "initialize" => {
                let r = json!({ "protocolVersion": m["params"]["protocolVersion"], "capabilities": { "tools": {} }, "serverInfo": { "name": "va", "version": env!("CARGO_PKG_VERSION") } });
                self.mcp_reply(&request_id, &rpc, r)
            }
            "tools/list" => {
                let list: Vec<Value> = self
                    .tools
                    .iter()
                    .map(|t| json!({ "name": t["name"], "description": t["description"], "inputSchema": t["input_schema"] }))
                    .collect();
                self.mcp_reply(&request_id, &rpc, json!({ "tools": list }))
            }
            "tools/call" => {
                let Some(id) = m["params"]["_meta"]["claudecode/toolUseId"].as_str().map(str::to_string) else {
                    let text = "This Claude Code CLI is too old for Visual Assembler: run claude update.";
                    return self.mcp_reply(&request_id, &rpc, json!({ "content": [{ "type": "text", "text": text }], "isError": true }));
                };
                match self.results.remove(&id) {
                    Some(r) => self.mcp_reply(&request_id, &rpc, r),
                    None => {
                        self.pending.insert(id, (request_id, rpc));
                        Ok(())
                    }
                }
            }
            _ => self.mcp_reply(&request_id, &rpc, json!({})),
        }
    }

    /// Whether this process is where the conversation left off.
    fn continues(&mut self, cfg: &Config, system: &str, messages: &[Value]) -> bool {
        let Some(last) = messages.iter().rposition(|m| m["role"] == "assistant") else { return false };
        let m = &messages[last];
        let has_results = messages[last + 1..].iter().flat_map(blocks).any(|b| b["type"] == "tool_result");
        m["provider"] == PROVIDER
            && m["raw"]["session"] == self.id.as_str()
            && m["raw"]["turn"] == self.turn
            && messages.len() == last + 2
            && has_results == self.awaiting
            && self.model == cfg.model
            && self.effort == cfg.effort
            && self.system == system
            && matches!(self.child.try_wait(), Ok(None))
    }

    /// The new user message (or the tool results) of a conversation this process already knows.
    fn feed(&mut self, message: &Value) -> Result<(), String> {
        if !self.awaiting {
            let content: Vec<Value> = blocks(message).filter_map(anthropic_user_block).collect();
            return self.user(content);
        }
        self.awaiting = false;
        self.results.clear();
        for (id, r) in tool_results(message) {
            match self.pending.remove(&id) {
                Some((request, rpc)) => self.mcp_reply(&request, &rpc, r)?,
                None => {
                    self.results.insert(id, r);
                }
            }
        }
        Ok(())
    }

    fn user(&mut self, content: Vec<Value>) -> Result<(), String> {
        self.send(&json!({ "type": "user", "message": { "role": "user", "content": content }, "parent_tool_use_id": null, "session_id": "" }))
    }

    /// Reads until the model calls tools or finishes.
    fn read_turn(&mut self, emit: &mut dyn FnMut(&str, &str), cancelled: &dyn Fn() -> bool) -> Result<Value, String> {
        let mut stream = AnthropicStream::new(&self.model);
        let mut content: Vec<Value> = Vec::new();
        let mut usage = json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 });
        let mut model = self.model.clone();
        let mut stop = String::new();
        loop {
            let Some(v) = self.recv(cancelled)? else { continue };
            match v["type"].as_str().unwrap_or("") {
                "control_request" => self.control(&v)?,
                "stream_event" if v["parent_tool_use_id"].is_null() => {
                    let ev = &v["event"];
                    if ev["type"] == "message_start" {
                        stream = AnthropicStream::new(&self.model); // an interrupted message is sent again
                    }
                    let more = stream.event(ev, &mut |kind, text| emit(kind, if kind == "tool" { tool_name(text) } else { text }))?;
                    if more {
                        continue;
                    }
                    let done = std::mem::replace(&mut stream, AnthropicStream::new(&self.model)).finish();
                    for k in ["input", "output", "cacheRead", "cacheWrite"] {
                        usage[k] = json!(usage[k].as_u64().unwrap_or(0) + done["usage"][k].as_u64().unwrap_or(0));
                    }
                    model = done["model"].as_str().unwrap_or("").to_string();
                    stop = done["stopReason"].as_str().unwrap_or("").to_string();
                    for b in done["content"].as_array().into_iter().flatten() {
                        let mut b = b.clone();
                        if b["type"] == "tool_use" {
                            b["name"] = json!(tool_name(b["name"].as_str().unwrap_or("")));
                        }
                        content.push(b);
                    }
                    if stop == "tool_use" {
                        self.awaiting = true;
                        break;
                    }
                }
                "result" => {
                    if v["is_error"] == true || v["subtype"].as_str().is_some_and(|s| s != "success") {
                        return Err(result_error(&v));
                    }
                    if !content.iter().any(|b| b["type"] == "text") {
                        if let Some(t) = v["result"].as_str().filter(|t| !t.is_empty()) {
                            content.push(json!({ "type": "text", "text": t }));
                        }
                    }
                    if stop != "refusal" {
                        stop = "end_turn".into();
                    }
                    break;
                }
                _ => {}
            }
        }
        self.turn += 1;
        Ok(json!({
            "model": model,
            "content": content,
            "raw": { "session": self.id, "turn": self.turn },
            "stopReason": stop,
            "usage": usage,
        }))
    }
}

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{t:x}-{}", N.fetch_add(1, Ordering::Relaxed))
}

fn tool_name(name: &str) -> &str {
    name.strip_prefix(TOOL_PREFIX).unwrap_or(name)
}

fn known_error(text: String) -> String {
    let l = text.to_lowercase();
    if l.contains("not logged in") || l.contains("/login") || l.contains("claude auth login") { "cliLogin".into() } else { text }
}

fn result_error(v: &Value) -> String {
    let text = v["result"].as_str().filter(|t| !t.is_empty()).map(str::to_string).unwrap_or_else(|| {
        let list: Vec<&str> = v["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        if list.is_empty() { v["subtype"].as_str().unwrap_or("error").to_string() } else { list.join("\n") }
    });
    known_error(text)
}

fn blocks(m: &Value) -> impl Iterator<Item = &Value> {
    m["content"].as_array().into_iter().flatten()
}

/// The last `max` bytes, cut at a character.
fn tail(s: &str, max: usize) -> &str {
    let mut at = s.len().saturating_sub(max);
    while !s.is_char_boundary(at) {
        at += 1;
    }
    &s[at..]
}

/// The tool results as MCP results. What the user wrote meanwhile goes along with the last one: the CLI takes
/// no user message inside a turn.
fn tool_results(message: &Value) -> Vec<(String, Value)> {
    let mut out: Vec<(String, Value)> = Vec::new();
    for b in blocks(message).filter(|b| b["type"] == "tool_result") {
        let mut content = vec![json!({ "type": "text", "text": b["content"].as_str().unwrap_or("") })];
        for img in b["images"].as_array().into_iter().flatten() {
            content.push(json!({ "type": "image", "data": img["data"], "mimeType": img["media_type"] }));
        }
        let r = json!({ "content": content, "isError": b["is_error"].as_bool().unwrap_or(false) });
        out.push((b["tool_use_id"].as_str().unwrap_or("").to_string(), r));
    }
    let said: Vec<Value> = blocks(message).filter(|b| b["type"] == "text").map(|b| json!({ "type": "text", "text": b["text"] })).collect();
    if let Some(list) = out.last_mut().and_then(|(_, r)| r["content"].as_array_mut()) {
        list.extend(said);
    }
    out
}

/// The first user message of a new process: the earlier conversation as text (another provider's, a reopened
/// or a stopped chat), then the user's new message.
fn opening(messages: &[Value]) -> Vec<Value> {
    let split = messages.iter().rposition(|m| m["role"] == "assistant").map(|i| i + 1).unwrap_or(0);
    let clip = |s: &str| -> String {
        if s.chars().count() <= TRANSCRIPT_RESULT_MAX {
            return s.to_string();
        }
        s.chars().take(TRANSCRIPT_RESULT_MAX).collect::<String>() + " […]"
    };
    let mut text = String::new();
    let mut last: Vec<Value> = Vec::new();
    for (i, m) in messages.iter().enumerate() {
        let who = if m["role"] == "assistant" { "Assistant" } else { "User" };
        for b in blocks(m) {
            match b["type"].as_str().unwrap_or("") {
                "tool_use" => text += &format!("[Assistant called {}: {}]\n\n", b["name"].as_str().unwrap_or(""), clip(&b["input"].to_string())),
                "tool_result" => text += &format!("[Tool result: {}]\n\n", clip(b["content"].as_str().unwrap_or(""))),
                "text" if i < split => text += &format!("{who}: {}\n\n", b["text"].as_str().unwrap_or("")),
                "text" | "image" if i >= split => last.extend(anthropic_user_block(b)),
                _ => {}
            }
        }
    }
    if last.is_empty() {
        last.push(json!({ "type": "text", "text": "Continue the task from where it stopped." }));
    }
    if !text.is_empty() {
        let head = format!("The conversation so far:\n\n<conversation>\n{}</conversation>\n\nThe user's next message follows.", tail(&text, TRANSCRIPT_MAX));
        last.insert(0, json!({ "type": "text", "text": head }));
    }
    last
}

/// One turn (blocking): the result has the same form as the other providers'.
pub(crate) fn turn(cfg: &Config, request: &Value, emit: &mut dyn FnMut(&str, &str), cancelled: &dyn Fn() -> bool) -> Result<Value, String> {
    let system = request["system"].as_str().unwrap_or("");
    let empty = Vec::new();
    let messages = request["messages"].as_array().unwrap_or(&empty);
    // an error or a cancel drops the session: the next turn starts a new process
    let mut live = SESSION.lock().ok().and_then(|mut s| s.take());
    if live.as_mut().is_some_and(|s| !s.continues(cfg, system, messages)) {
        live = None;
    }
    let mut s = match live {
        Some(mut s) => {
            s.feed(&messages[messages.len() - 1])?;
            s
        }
        None => {
            let tools = request["tools"].as_array().cloned().unwrap_or_default();
            let mut s = Session::start(cfg, system, &tools, cancelled)?;
            s.user(opening(messages))?;
            s
        }
    };
    let out = s.read_turn(emit, cancelled)?;
    if let Ok(mut slot) = SESSION.lock() {
        *slot = Some(s);
    }
    Ok(out)
}

/// The models the CLI offers; also shows whether it starts at all.
pub(crate) fn models(cfg: &Config) -> Result<Vec<String>, String> {
    Session::start(cfg, "", &[], &|| false).map(|s| s.models.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_results_carry_images_and_what_the_user_wrote() {
        let m = json!({ "role": "user", "content": [
            { "type": "tool_result", "tool_use_id": "a", "content": "one" },
            { "type": "tool_result", "tool_use_id": "b", "content": "two", "is_error": true, "images": [{ "media_type": "image/png", "data": "AA==" }] },
            { "type": "text", "text": "wait" }
        ] });
        let r = tool_results(&m);
        assert_eq!(r[0], ("a".into(), json!({ "content": [{ "type": "text", "text": "one" }], "isError": false })));
        assert_eq!(r[1].1["isError"], true);
        assert_eq!(r[1].1["content"][1], json!({ "type": "image", "data": "AA==", "mimeType": "image/png" }));
        assert_eq!(r[1].1["content"][2]["text"], "wait");
    }

    #[test]
    fn a_new_process_gets_the_earlier_conversation_as_text() {
        let first = [json!({ "role": "user", "content": [{ "type": "text", "text": "hi" }] })];
        assert_eq!(opening(&first), vec![json!({ "type": "text", "text": "hi" })]);
        let more = [
            first[0].clone(),
            json!({ "role": "assistant", "content": [{ "type": "text", "text": "ok" }, { "type": "tool_use", "id": "1", "name": "build", "input": {} }] }),
            json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "1", "content": "built" }] }),
        ];
        let o = opening(&more);
        let t = o[0]["text"].as_str().unwrap();
        assert!(t.contains("User: hi") && t.contains("called build") && t.contains("Tool result: built"));
        assert_eq!(o.len(), 2);
    }

    #[test]
    fn tail_cuts_at_a_character() {
        assert_eq!(tail("aőb", 2), "b");
        assert_eq!(tail("abc", 10), "abc");
    }

    #[test]
    fn a_missing_sign_in_is_recognised() {
        assert_eq!(result_error(&json!({ "result": "Not logged in · Please run /login" })), "cliLogin");
        assert_eq!(result_error(&json!({ "subtype": "error_during_execution", "errors": ["x"] })), "x");
    }

    /// The installed CLI with the user's sign-in: cargo test --lib real_claude_cli -- --ignored
    #[test]
    #[ignore]
    fn real_claude_cli() {
        let cfg = Config { exe: find("").expect("claude"), dir: std::env::temp_dir().join("va-claude-cli-test"), model: "sonnet".into(), effort: "low".into() };
        println!("models: {:?}", models(&cfg).unwrap());
        let mut req = json!({
            "system": "You are a test assistant.",
            "tools": [{ "name": "add", "description": "adds two numbers", "input_schema": { "type": "object", "properties": { "a": { "type": "number" }, "b": { "type": "number" } } } }],
            "messages": [{ "role": "user", "content": [{ "type": "text", "text": "Call add twice in parallel, for 1+2 and 3+4, then tell the results exactly as the tool gave them." }] }]
        });
        let push = |req: &mut Value, r: &Value| req["messages"].as_array_mut().unwrap().push(json!({ "role": "assistant", "content": r["content"], "raw": r["raw"], "provider": PROVIDER }));
        let mut text = String::new();
        let mut r = turn(&cfg, &req, &mut |_, t| text += t, &|| false).unwrap();
        let mut calls = 0;
        while r["stopReason"] == "tool_use" {
            println!("{r}");
            let results: Vec<Value> = blocks(&r)
                .filter(|b| b["type"] == "tool_use")
                .map(|b| {
                    assert_eq!(b["name"], "add");
                    calls += 1;
                    json!({ "type": "tool_result", "tool_use_id": b["id"], "content": format!("R{}", b["input"]["a"].as_f64().unwrap() + 1000.0) })
                })
                .collect();
            push(&mut req, &r);
            req["messages"].as_array_mut().unwrap().push(json!({ "role": "user", "content": results }));
            r = turn(&cfg, &req, &mut |_, t| text += t, &|| false).unwrap();
        }
        println!("{r}\n{text}");
        assert_eq!(calls, 2);
        assert!(r["content"].to_string().contains("R1001") && r["content"].to_string().contains("R1003"));
        // the next prompt goes to the same process, a stopped one starts over from the transcript
        let session = r["raw"]["session"].clone();
        push(&mut req, &r);
        req["messages"].as_array_mut().unwrap().push(json!({ "role": "user", "content": [{ "type": "text", "text": "Repeat the first result only." }] }));
        let same = turn(&cfg, &req, &mut |_, _| {}, &|| false).unwrap();
        assert_eq!(same["raw"]["session"], session);
        assert!(same["content"].to_string().contains("R1001"));
        assert_eq!(turn(&cfg, &req, &mut |_, _| {}, &|| true).unwrap_err(), "cancelled");
        let again = turn(&cfg, &req, &mut |_, _| {}, &|| false).unwrap();
        assert_ne!(again["raw"]["session"], session);
        assert!(again["content"].to_string().contains("R1001"));
        SESSION.lock().unwrap().take();
    }
}
