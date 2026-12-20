//! MCP server: other programs' models (Claude Code, Claude Desktop, any MCP client) use VA's tools.
//! The tools are those of the AI assistant and stay in the frontend (www/mcp-server.js, ai-agent.js), with the
//! same approval before a file is changed. Here is the transport: Streamable HTTP on 127.0.0.1 with a bearer token,
//! and `c64-visual-assembler --mcp`, a stdio bridge to it (no window; port and token come from the config file).
//! A `tools/call` goes to the frontend as the event `mcp-call`; `mcp_result` brings its answer.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::{read_config, write_config};

const DEFAULT_PORT: u16 = 6510;
const PROTOCOLS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const BODY_MAX: usize = 32 * 1024 * 1024;
const HEADER_MAX: u64 = 64 * 1024;
const TOOLS_FILE: &str = "mcp-tools.json"; // the tool list for the bridge while VA is not running
const KEEP_ALIVE: Duration = Duration::from_secs(5);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ── the server ───────────────────────────────────────────────────────────────

struct Call {
    tx: Sender<Value>,
    session: String,
    rpc: Value,
}

type Emit = Box<dyn Fn(&str, Value) + Send + Sync>;

struct Ctx {
    token: String,
    /// {tools, instructions} as the frontend registered them
    offer: Mutex<Value>,
    calls: Mutex<HashMap<String, Call>>,
    next: AtomicU64,
    emit: Emit,
}

impl Ctx {
    fn new(token: String, emit: Emit) -> Self {
        Ctx { token, offer: Mutex::new(json!({})), calls: Mutex::new(HashMap::new()), next: AtomicU64::new(1), emit }
    }

    fn take_call(&self, id: &str) -> Option<Call> {
        let call = lock(&self.calls).remove(id);
        call
    }

    /// Forgets a call nobody waits for; the frontend closes its approval.
    fn cancel(&self, id: &str) {
        if self.take_call(id).is_some() {
            (self.emit)("mcp-cancel", json!({ "id": id }));
        }
    }

    fn cancel_all(&self) {
        let ids: Vec<String> = lock(&self.calls).keys().cloned().collect();
        for id in ids {
            self.cancel(&id);
        }
    }
}

struct Request {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

/// Reads the start line and the headers (names in lower case).
fn read_head<R: BufRead>(r: &mut R) -> Option<(String, HashMap<String, String>)> {
    let mut limited = r.take(HEADER_MAX);
    let mut first = String::new();
    limited.read_line(&mut first).ok()?;
    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        if limited.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        let (k, v) = line.split_once(':')?;
        headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
    }
    Some((first.trim_end().to_string(), headers))
}

fn read_request(stream: &TcpStream) -> Option<Request> {
    let mut r = BufReader::new(stream.try_clone().ok()?);
    let (first, headers) = read_head(&mut r)?;
    let mut parts = first.split_whitespace();
    let (method, path) = (parts.next()?.to_string(), parts.next()?.to_string());
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > BODY_MAX {
        return None;
    }
    if headers.get("expect").is_some_and(|v| v.eq_ignore_ascii_case("100-continue")) {
        let mut out = stream;
        out.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").ok()?;
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body).ok()?;
    Some(Request { method, path, headers, body })
}

fn respond(mut s: &TcpStream, status: &str, extra: &str, body: &str) -> std::io::Result<()> {
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n", body.len());
    s.write_all((head + body).as_bytes())?;
    s.flush()
}

fn rpc_result(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn tool_error(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

fn initialize(params: &Value, offer: &Value) -> Value {
    let asked = params["protocolVersion"].as_str().unwrap_or("");
    let version = PROTOCOLS.iter().find(|p| **p == asked).unwrap_or(&PROTOCOLS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": "visual-assembler", "title": "C64 Visual Assembler Studio", "version": env!("CARGO_PKG_VERSION") },
        "instructions": offer["instructions"].as_str().unwrap_or(""),
    })
}

fn tool_list(offer: &Value) -> Value {
    json!({ "tools": if offer["tools"].is_array() { offer["tools"].clone() } else { json!([]) } })
}

/// host[:port] of this computer? A web page that reaches us by another name (DNS rebinding) does not pass.
fn is_local(host: &str) -> bool {
    let name = host.rsplit_once(':').filter(|(_, p)| p.parse::<u16>().is_ok()).map_or(host, |(h, _)| h);
    name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost")
}

fn client_gone(stream: &TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return true;
    }
    let gone = match stream.peek(&mut [0u8; 1]) {
        Ok(n) => n == 0,
        Err(e) => e.kind() != std::io::ErrorKind::WouldBlock,
    };
    stream.set_nonblocking(false).is_err() || gone
}

fn handle(ctx: &Ctx, stream: TcpStream) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(15)))?;
    stream.set_write_timeout(Some(Duration::from_secs(15)))?;
    let s = &stream;
    let Some(req) = read_request(s) else { return respond(s, "400 Bad Request", "", "{}") };
    let header = |k: &str| req.headers.get(k).map(String::as_str).unwrap_or("");
    let origin = header("origin");
    let origin_ok = origin.is_empty() || origin.split_once("://").is_some_and(|(_, h)| is_local(h));
    if !is_local(header("host")) || !origin_ok {
        return respond(s, "403 Forbidden", "", "{}");
    }
    if req.path.split('?').next() != Some("/mcp") {
        return respond(s, "404 Not Found", "", "{}");
    }
    if header("authorization").strip_prefix("Bearer ").map(str::trim) != Some(ctx.token.as_str()) {
        return respond(s, "401 Unauthorized", "WWW-Authenticate: Bearer\r\n", "{}");
    }
    match req.method.as_str() {
        "POST" => {}
        "DELETE" => return respond(s, "200 OK", "", "{}"), // the end of a session: nothing is kept for one
        _ => return respond(s, "405 Method Not Allowed", "Allow: POST, DELETE\r\n", "{}"),
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&req.body) else {
        return respond(s, "400 Bad Request", "", &rpc_error(&Value::Null, -32700, "Parse error").to_string());
    };
    if !msg.is_object() {
        return respond(s, "400 Bad Request", "", &rpc_error(&Value::Null, -32600, "One JSON-RPC message per request").to_string());
    }
    let session = header("mcp-session-id");
    let (id, params) = (&msg["id"], &msg["params"]);
    let method = msg["method"].as_str().unwrap_or("");
    if id.is_null() || method.is_empty() {
        if method == "notifications/cancelled" && !session.is_empty() {
            let found = lock(&ctx.calls).iter().find(|(_, c)| c.session == session && c.rpc == params["requestId"]).map(|(k, _)| k.clone());
            if let Some(call) = found {
                ctx.cancel(&call);
            }
        }
        return respond(s, "202 Accepted", "", "");
    }
    let ok = |result: Value| respond(s, "200 OK", "", &rpc_result(id, result).to_string());
    match method {
        "initialize" => {
            let body = rpc_result(id, initialize(params, &lock(&ctx.offer))).to_string();
            respond(s, "200 OK", &format!("Mcp-Session-Id: {}\r\n", random_hex()), &body)
        }
        "ping" => ok(json!({})),
        "tools/list" => {
            let list = tool_list(&lock(&ctx.offer));
            ok(list)
        }
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("");
            let known = lock(&ctx.offer)["tools"].as_array().is_some_and(|l| l.iter().any(|t| t["name"] == name));
            if !known {
                return respond(s, "200 OK", "", &rpc_error(id, -32602, &format!("Unknown tool: {name}")).to_string());
            }
            call_tool(ctx, s, id, params, session, header("accept").contains("text/event-stream"))
        }
        _ => respond(s, "200 OK", "", &rpc_error(id, -32601, "Method not found").to_string()),
    }
}

/// Waits for the frontend, as long as it takes: the user may be reading a diff. An event stream keeps the
/// connection and the client's time limit alive meanwhile.
fn call_tool(ctx: &Ctx, stream: &TcpStream, rpc: &Value, params: &Value, session: &str, sse: bool) -> std::io::Result<()> {
    let (tx, rx) = channel();
    let id = format!("mcp-{}", ctx.next.fetch_add(1, Ordering::Relaxed));
    lock(&ctx.calls).insert(id.clone(), Call { tx, session: session.to_string(), rpc: rpc.clone() });
    let input = if params["arguments"].is_object() { params["arguments"].clone() } else { json!({}) };
    (ctx.emit)("mcp-call", json!({ "id": id, "name": params["name"], "input": input }));

    let send = |text: String| -> std::io::Result<()> {
        let mut out = stream;
        out.write_all(text.as_bytes())?;
        out.flush()
    };
    let wait = || -> std::io::Result<Option<Value>> {
        if sse {
            send("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n".into())?;
        }
        let progress = &params["_meta"]["progressToken"];
        let start = Instant::now();
        let mut last = start;
        loop {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(result) => return Ok(Some(result)),
                Err(RecvTimeoutError::Disconnected) => return Ok(Some(tool_error("The call was cancelled."))),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if client_gone(stream) {
                return Ok(None);
            }
            if sse && last.elapsed() >= KEEP_ALIVE {
                last = Instant::now();
                send(if progress.is_null() {
                    ": waiting\n\n".into()
                } else {
                    let note = json!({ "jsonrpc": "2.0", "method": "notifications/progress",
                        "params": { "progressToken": progress, "progress": start.elapsed().as_secs(), "message": "Visual Assembler is working or waits for the user's approval" } });
                    format!("event: message\ndata: {note}\n\n")
                })?;
            }
        }
    };
    let result = match wait() {
        Ok(Some(r)) => r,
        other => {
            ctx.cancel(&id);
            return other.map(|_| ());
        }
    };
    let body = rpc_result(rpc, result).to_string();
    if sse {
        send(format!("event: message\ndata: {body}\n\n"))
    } else {
        respond(stream, "200 OK", "", &body)
    }
}

struct Server {
    port: u16,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Server {
    fn start(ctx: Arc<Ctx>, port: u16) -> Result<Self, String> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let thread = std::thread::spawn(move || {
            for stream in listener.incoming() {
                if stopped.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                };
                let ctx = ctx.clone();
                std::thread::spawn(move || {
                    let _ = handle(&ctx, stream);
                });
            }
        });
        Ok(Server { port, stop, thread: Some(thread) })
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // accept() wakes up for this connection; the port is free once the thread has ended
        if TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)), Duration::from_secs(1)).is_ok() {
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }
}

// ── the app's side ───────────────────────────────────────────────────────────

#[derive(Default)]
struct App {
    ctx: Option<Arc<Ctx>>,
    server: Option<Server>,
    error: String,
}

fn app_state() -> &'static Mutex<App> {
    static APP: OnceLock<Mutex<App>> = OnceLock::new();
    APP.get_or_init(Default::default)
}

fn random_hex() -> String {
    let mut b = [0u8; 24];
    getrandom::fill(&mut b).expect("the system has no random source");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// (enabled, port, token) of a config
fn settings(cfg: &Value) -> (bool, u16, String) {
    let m = &cfg["mcp"];
    let port = m["port"].as_u64().and_then(|p| u16::try_from(p).ok()).filter(|p| *p >= 1024).unwrap_or(DEFAULT_PORT);
    (m["enabled"].as_bool().unwrap_or(false), port, m["token"].as_str().unwrap_or("").to_string())
}

/// This program as a client has to start it (an AppImage runs from a temporary mount).
fn own_exe() -> String {
    std::env::var("APPIMAGE")
        .ok()
        .filter(|p| !p.is_empty())
        .or_else(|| std::env::current_exe().ok().map(|p| p.to_string_lossy().to_string()))
        .unwrap_or_default()
}

fn status(app: &AppHandle) -> Value {
    let (enabled, port, token) = settings(&read_config(app));
    let st = lock(app_state());
    json!({ "enabled": enabled, "port": port, "token": token, "running": st.server.is_some(), "error": st.error, "exe": own_exe() })
}

/// Starts or stops the server as the config says.
fn apply(app: &AppHandle) {
    let mut cfg = read_config(app);
    let (enabled, port, mut token) = settings(&cfg);
    if enabled && token.is_empty() {
        token = random_hex();
        cfg["mcp"]["token"] = json!(token);
        write_config(app, &cfg);
    }
    let mut st = lock(app_state());
    st.error.clear();
    if st.server.as_ref().is_some_and(|s| !enabled || s.port != port) {
        st.server = None;
        if let Some(ctx) = &st.ctx {
            ctx.cancel_all();
        }
    }
    if !enabled || st.server.is_some() {
        return;
    }
    let Some(old) = st.ctx.clone() else { return }; // before the frontend registered its tools
    let handle = app.clone();
    let ctx = Arc::new(Ctx::new(token, Box::new(move |event, payload| {
        let _ = handle.emit(event, payload);
    })));
    let offer = lock(&old.offer).clone();
    *lock(&ctx.offer) = offer;
    st.ctx = Some(ctx.clone());
    match Server::start(ctx, port) {
        Ok(s) => st.server = Some(s),
        Err(e) => st.error = e,
    }
}

/// The frontend is ready: its tools (in MCP form) and the instructions for the client's model.
#[tauri::command]
pub async fn mcp_register(app: AppHandle, tools: Value, instructions: String) -> Value {
    let offer = json!({ "tools": tools, "instructions": instructions });
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join(TOOLS_FILE), offer.to_string());
    }
    {
        let mut st = lock(app_state());
        let ctx = st.ctx.get_or_insert_with(|| Arc::new(Ctx::new(String::new(), Box::new(|_, _| {}))));
        ctx.cancel_all(); // a reloaded page does not answer the old ones
        *lock(&ctx.offer) = offer;
    }
    apply(&app);
    status(&app)
}

#[tauri::command]
pub async fn mcp_status(app: AppHandle) -> Value {
    status(&app)
}

#[tauri::command]
pub async fn mcp_configure(app: AppHandle, enabled: bool, port: u16) -> Value {
    let mut cfg = read_config(&app);
    if !cfg["mcp"].is_object() {
        cfg["mcp"] = json!({});
    }
    cfg["mcp"]["enabled"] = json!(enabled);
    cfg["mcp"]["port"] = json!(if port >= 1024 { port } else { DEFAULT_PORT });
    write_config(&app, &cfg);
    apply(&app);
    status(&app)
}

/// The answer to an `mcp-call`: an MCP tool result ({content, isError}).
#[tauri::command]
pub async fn mcp_result(id: String, result: Value) {
    let ctx = lock(app_state()).ctx.clone();
    if let Some(call) = ctx.and_then(|c| c.take_call(&id)) {
        let _ = call.tx.send(result);
    }
}

// ── the stdio bridge ─────────────────────────────────────────────────────────

/// Tauri's app_config_dir without an app.
fn config_dir() -> Option<PathBuf> {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).ok()?;
    let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) {
        env("APPDATA")?
    } else if cfg!(target_os = "macos") {
        env("HOME")?.join("Library/Application Support")
    } else {
        env("XDG_CONFIG_HOME").filter(|p| p.is_absolute()).or_else(|| Some(env("HOME")?.join(".config")))?
    };
    Some(base.join(conf["identifier"].as_str()?))
}

fn read_json(path: &Path) -> Value {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}))
}

type Connections = Mutex<HashMap<String, TcpStream>>;

/// Sends one message to the server and hands its answers on. Err: it got no answer.
fn forward(msg: &Value, port: u16, token: &str, open: &Connections, out: &dyn Fn(&str)) -> Result<(), String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let is_request = !msg["id"].is_null();
    let key = msg["id"].to_string();
    if is_request {
        lock(open).insert(key.clone(), s.try_clone().map_err(|e| e.to_string())?);
    }
    let mut answered = !is_request;
    let talk = || -> Result<(), String> {
        let body = msg.to_string();
        let head = format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        s.write_all((head + &body).as_bytes()).map_err(|e| e.to_string())?;
        let mut r = BufReader::new(s);
        let (first, headers) = read_head(&mut r).ok_or("no answer")?;
        match first.split_whitespace().nth(1).unwrap_or("") {
            "200" => {}
            "202" => return Ok(()),
            code => return Err(format!("the server answered {code}")),
        }
        if headers.get("content-type").is_some_and(|t| t.starts_with("text/event-stream")) {
            for line in r.lines() {
                let line = line.map_err(|e| e.to_string())?;
                if let Some(data) = line.strip_prefix("data: ") {
                    answered = answered || serde_json::from_str::<Value>(data).is_ok_and(|v| v["id"] == msg["id"]);
                    out(data);
                }
            }
        } else {
            let mut text = String::new();
            r.read_to_string(&mut text).map_err(|e| e.to_string())?;
            answered = true;
            out(&text);
        }
        Ok(())
    };
    let res = talk();
    // taken out already: the client cancelled it and expects no answer
    let cancelled = is_request && lock(open).remove(&key).is_none();
    if answered || cancelled {
        return Ok(());
    }
    res.and(Err("the connection was closed".to_string()))
}

/// What the bridge says while VA does not answer: the tools are known, calling one explains what to do.
fn offline(msg: &Value, offer: &Value, why: &str) -> Option<Value> {
    let id = &msg["id"];
    if id.is_null() {
        return None;
    }
    Some(match msg["method"].as_str().unwrap_or("") {
        "initialize" => rpc_result(id, initialize(&msg["params"], offer)),
        "ping" => rpc_result(id, json!({})),
        "tools/list" => rpc_result(id, tool_list(offer)),
        "tools/call" => rpc_result(id, tool_error(why)),
        _ => rpc_error(id, -32601, "Method not found"),
    })
}

/// One line per message; a failed write means the client is gone, and stdin ends too.
fn print_line(text: &str) {
    let mut o = std::io::stdout().lock();
    let _ = writeln!(o, "{}", text.trim_end());
    let _ = o.flush();
}

/// `--mcp`: JSON-RPC lines between stdin / stdout and the server of the running VA.
pub fn bridge() {
    let Some(dir) = config_dir() else {
        eprintln!("No config folder.");
        return;
    };
    let dir = Arc::new(dir);
    let open: Arc<Connections> = Default::default();
    let busy = Arc::new(AtomicUsize::new(0));
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            print_line(&rpc_error(&Value::Null, -32700, "Parse error").to_string());
            continue;
        };
        if msg["method"] == "notifications/cancelled" {
            // the server sees the closed connection
            let connection = lock(&open).remove(&msg["params"]["requestId"].to_string());
            if let Some(c) = connection {
                let _ = c.shutdown(Shutdown::Both);
            }
            continue;
        }
        let (dir, open, count) = (dir.clone(), open.clone(), busy.clone());
        busy.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || {
            let (enabled, port, token) = settings(&read_json(&dir.join("config.json")));
            let why = if !enabled {
                "The MCP server of Visual Assembler is off. Ask the user to start Visual Assembler and turn it on in Settings → AI → MCP server.".to_string()
            } else {
                match forward(&msg, port, &token, &open, &print_line) {
                    Ok(()) => String::new(),
                    Err(e) => format!("Visual Assembler does not answer ({e}). Ask the user to start Visual Assembler, then call the tool again."),
                }
            };
            if !why.is_empty() {
                if let Some(answer) = offline(&msg, &read_json(&dir.join(TOOLS_FILE)), &why) {
                    print_line(&answer.to_string());
                }
            }
            count.fetch_sub(1, Ordering::SeqCst);
        });
    }
    // the client is gone: the last short answers may still go out
    let end = Instant::now() + Duration::from_secs(2);
    while busy.load(Ordering::SeqCst) > 0 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Events = Arc<Mutex<Vec<(String, Value)>>>;

    /// A server whose frontend is `answer` (None: it never answers); the events it got.
    fn server(answer: fn(&Value) -> Option<Value>) -> (Arc<Ctx>, Server, Events) {
        let events: Events = Default::default();
        let log = events.clone();
        let ctx = Arc::new_cyclic(|weak: &std::sync::Weak<Ctx>| {
            let weak = weak.clone();
            Ctx::new("secret".into(), Box::new(move |event, payload| {
                lock(&log).push((event.to_string(), payload.clone()));
                if event != "mcp-call" {
                    return;
                }
                if let (Some(result), Some(ctx)) = (answer(&payload), weak.upgrade()) {
                    ctx.take_call(payload["id"].as_str().unwrap()).unwrap().tx.send(result).unwrap();
                }
            }))
        });
        *lock(&ctx.offer) = json!({ "tools": [{ "name": "build" }], "instructions": "hello" });
        let s = Server::start(ctx.clone(), 0).unwrap();
        (ctx, s, events)
    }

    fn built(p: &Value) -> Option<Value> {
        Some(json!({ "content": [{ "type": "text", "text": format!("{} {}", p["name"].as_str().unwrap(), p["input"]["n"]) }], "isError": false }))
    }

    fn raw(port: u16, request: &str) -> String {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.write_all(request.as_bytes()).unwrap();
        let mut text = String::new();
        s.read_to_string(&mut text).unwrap();
        text
    }

    fn post(port: u16, headers: &str, body: &str) -> String {
        raw(port, &format!("POST /mcp HTTP/1.1\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()))
    }

    fn ask(port: u16, token: &str, msg: Value) -> Result<Vec<Value>, String> {
        let got = Mutex::new(Vec::new());
        forward(&msg, port, token, &Default::default(), &|t| lock(&got).push(serde_json::from_str(t).unwrap()))?;
        Ok(got.into_inner().unwrap())
    }

    fn until(what: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(10);
        while !what() {
            assert!(Instant::now() < end, "timeout");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn lists_and_calls_tools() {
        let (_ctx, s, _) = server(built);
        let init = ask(s.port, "secret", json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } })).unwrap();
        assert_eq!(init[0]["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(init[0]["result"]["instructions"], "hello");
        assert!(ask(s.port, "secret", json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).unwrap().is_empty());
        let list = ask(s.port, "secret", json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).unwrap();
        assert_eq!(list[0]["result"]["tools"][0]["name"], "build");
        let call = ask(s.port, "secret", json!({ "jsonrpc": "2.0", "id": "x", "method": "tools/call", "params": { "name": "build", "arguments": { "n": 3 } } })).unwrap();
        assert_eq!(call[0]["id"], "x");
        assert_eq!(call[0]["result"]["content"][0]["text"], "build 3");
        let bad = ask(s.port, "secret", json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "nope" } })).unwrap();
        assert_eq!(bad[0]["error"]["code"], -32602);
    }

    #[test]
    fn a_client_without_event_streams_gets_plain_json() {
        let (_ctx, s, _) = server(built);
        let r = post(
            s.port,
            "Host: localhost\r\nAuthorization: Bearer secret\r\nAccept: application/json\r\n",
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"build","arguments":{"n":1}}}"#,
        );
        assert!(r.contains("Content-Type: application/json"), "{r}");
        assert!(r.contains("build 1"), "{r}");
    }

    #[test]
    fn refuses_strangers() {
        let (_ctx, s, events) = server(built);
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let auth = "Authorization: Bearer secret\r\n";
        assert!(post(s.port, "Host: 127.0.0.1\r\n", body).starts_with("HTTP/1.1 401"));
        assert!(post(s.port, "Host: 127.0.0.1\r\nAuthorization: Bearer wrong\r\n", body).starts_with("HTTP/1.1 401"));
        assert!(post(s.port, &format!("Host: evil.example\r\n{auth}"), body).starts_with("HTTP/1.1 403"));
        assert!(post(s.port, &format!("Host: 127.0.0.1\r\nOrigin: https://evil.example\r\n{auth}"), body).starts_with("HTTP/1.1 403"));
        assert!(post(s.port, &format!("Host: 127.0.0.1\r\nOrigin: http://localhost:1430\r\n{auth}"), body).starts_with("HTTP/1.1 200"));
        assert!(raw(s.port, &format!("GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}\r\n")).starts_with("HTTP/1.1 405"));
        assert!(post(s.port, &format!("Host: 127.0.0.1\r\n{auth}"), "{").starts_with("HTTP/1.1 400"));
        assert!(lock(&events).is_empty());
    }

    #[test]
    fn a_cancelled_call_reaches_the_frontend() {
        let (ctx, s, events) = server(|_| None);
        let port = s.port;
        let open: Arc<Connections> = Default::default();
        let o = open.clone();
        let t = std::thread::spawn(move || {
            let msg = json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": "build" } });
            forward(&msg, port, "secret", &o, &|t| panic!("answered: {t}"))
        });
        until(|| !lock(&events).is_empty());
        let connection = lock(&open).remove("7").unwrap();
        connection.shutdown(Shutdown::Both).unwrap();
        assert!(t.join().unwrap().is_ok());
        until(|| lock(&events).iter().any(|(e, _)| e == "mcp-cancel"));
        assert!(lock(&ctx.calls).is_empty());

        // the same over HTTP: by the session and the request id; another session's call is left alone
        let session = |name: &str| format!("Host: localhost\r\nAuthorization: Bearer secret\r\nMcp-Session-Id: {name}\r\n");
        let (a, b) = (session("A"), session("B"));
        let mine = a.clone();
        let call = std::thread::spawn(move || post(port, &mine, r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"build"}}"#));
        until(|| !lock(&ctx.calls).is_empty());
        let cancel = r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":7}}"#;
        post(port, &b, cancel);
        assert_eq!(lock(&ctx.calls).len(), 1);
        post(port, &a, cancel);
        assert!(call.join().unwrap().contains("cancelled"));
    }

    #[test]
    fn stopping_frees_the_port() {
        let (ctx, s, _) = server(built);
        let port = s.port;
        assert!(Server::start(ctx.clone(), port).is_err());
        drop(s);
        assert!(Server::start(ctx, port).is_ok());
    }

    #[test]
    fn the_bridge_explains_a_missing_app() {
        let offer = json!({ "tools": [{ "name": "build" }], "instructions": "i" });
        let ans = |m: &str| offline(&json!({ "id": 1, "method": m, "params": {} }), &offer, "start VA").unwrap();
        assert_eq!(ans("initialize")["result"]["instructions"], "i");
        assert_eq!(ans("tools/list")["result"]["tools"][0]["name"], "build");
        assert_eq!(ans("tools/call")["result"]["isError"], true);
        assert!(offline(&json!({ "method": "notifications/initialized" }), &offer, "").is_none());
        assert!(ask(1, "x", json!({ "id": 1, "method": "ping" })).is_err());
    }

    #[test]
    fn the_config_folder_is_the_apps() {
        assert!(config_dir().unwrap().ends_with("hu.zstarczali.c64visualassembler"));
        assert_eq!(settings(&json!({})), (false, DEFAULT_PORT, String::new()));
        assert_eq!(settings(&json!({ "mcp": { "enabled": true, "port": 80, "token": "t" } })), (true, DEFAULT_PORT, "t".into()));
    }
}
