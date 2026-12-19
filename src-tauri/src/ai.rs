//! AI assistant: one model turn per call (the agent loop runs in the frontend, where the VA tools live).
//! Providers: Anthropic (Messages API), OpenAI (Responses API: reasoning models take function tools
//! only there, and the pro / codex models exist only there), DeepSeek (Chat Completions) and the
//! user's own Claude Code CLI ("claude-cli", no key: ai_cli.rs).
//! The keys stay in the config (`cfg["ai"]["keys"]`); the frontend only learns whether one is set.
//!
//! Internal message format (from / to the frontend):
//!   {role: "user" | "assistant", content: [block], provider?, raw?}
//!   block = {type: "text", text} | {type: "tool_use", id, name, input}
//!         | {type: "tool_result", tool_use_id, content: "…", is_error?, images?: [{media_type, data}]}
//!         | {type: "thinking", text}          (assistant, display only)
//! An assistant message carries the provider's own message in `raw` (thinking signatures, DeepSeek
//! reasoning): replayed unchanged when the provider is the same, otherwise rebuilt from `content`.

use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::ai_cli::{self, PROVIDER as CLI};
use crate::{read_config, write_config};

pub(crate) const PROVIDERS: [&str; 4] = [CLI, "anthropic", "openai", "deepseek"];

fn default_base(provider: &str) -> &'static str {
    match provider {
        CLI => "",
        "anthropic" => "https://api.anthropic.com/v1",
        "deepseek" => "https://api.deepseek.com",
        _ => "https://api.openai.com/v1",
    }
}

fn default_model(provider: &str) -> &'static str {
    match provider {
        CLI => "", // the CLI's own default
        "anthropic" => "claude-opus-5-5",
        "deepseek" => "deepseek-chat",
        _ => "gpt-5",
    }
}

fn valid_provider(p: &str) -> Option<&'static str> {
    PROVIDERS.iter().copied().find(|x| *x == p)
}

fn ai_cfg(cfg: &Value) -> Value {
    if cfg["ai"].is_object() { cfg["ai"].clone() } else { json!({}) }
}

fn base_url(ai: &Value, provider: &str) -> String {
    let custom = ai["baseUrls"][provider].as_str().map(str::trim).unwrap_or("");
    let url = if custom.is_empty() { default_base(provider) } else { custom };
    url.trim_end_matches('/').to_string()
}

fn key_of(ai: &Value, provider: &str) -> String {
    ai["keys"][provider].as_str().map(str::trim).unwrap_or("").to_string()
}

fn model_of(ai: &Value, provider: &str) -> String {
    let m = ai["models"][provider].as_str().map(str::trim).unwrap_or("");
    if m.is_empty() { default_model(provider).to_string() } else { m.to_string() }
}

fn cli_exe(ai: &Value) -> Option<std::path::PathBuf> {
    ai_cli::find(ai["cliPath"].as_str().unwrap_or(""))
}

fn cli_config(app: &AppHandle, ai: &Value, model: String) -> Result<ai_cli::Config, String> {
    use tauri::Manager;
    Ok(ai_cli::Config {
        exe: cli_exe(ai).ok_or("noKey")?,
        dir: app.path().app_cache_dir().map_err(|e| e.to_string())?.join("claude-cli"),
        model,
        effort: ai["effort"].as_str().unwrap_or("high").to_string(),
    })
}

/// The settings without the keys: {provider, models, baseUrls, effort, maxSteps, knowledgePath, imageModel, hasKey, keyHint, defaults}.
#[tauri::command]
pub fn ai_get_settings(app: AppHandle) -> Value {
    let ai = ai_cfg(&read_config(&app));
    let mut has = json!({});
    let mut hint = json!({});
    let mut defaults = json!({});
    let mut models = json!({});
    let cli = cli_exe(&ai);
    // nothing chosen yet, no key, but Claude Code is installed: that one works right away
    let first = if cli.is_some() && PROVIDERS.iter().all(|p| key_of(&ai, p).is_empty()) { CLI } else { "anthropic" };
    for p in PROVIDERS {
        let k = key_of(&ai, p);
        // the CLI needs no key, only to be installed
        has[p] = json!(if p == CLI { cli.is_some() } else { !k.is_empty() });
        let tail: String = k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
        hint[p] = json!(if k.len() > 8 { format!("…{tail}") } else { String::new() });
        defaults[p] = json!({ "model": default_model(p), "baseUrl": default_base(p) });
        models[p] = json!(model_of(&ai, p));
    }
    json!({
        "provider": ai["provider"].as_str().and_then(valid_provider).unwrap_or(first),
        "models": models,
        "baseUrls": if ai["baseUrls"].is_object() { ai["baseUrls"].clone() } else { json!({}) },
        "effort": ai["effort"].as_str().unwrap_or("high"),
        "maxSteps": ai["maxSteps"].as_u64().unwrap_or(25),
        "maxOutput": ai["maxOutput"].as_u64().unwrap_or(0),
        "autoContinue": ai["autoContinue"].as_u64().unwrap_or(3),
        "knowledgePath": ai["knowledgePath"].as_str().unwrap_or(""),
        "skillDirs": if ai["skillDirs"].is_array() { ai["skillDirs"].clone() } else { json!([]) },
        "imageModel": ai["imageModel"].as_str().unwrap_or(""),
        "cliPath": ai["cliPath"].as_str().unwrap_or(""),
        "cliFound": cli.map(|c| c.to_string_lossy().to_string()).unwrap_or_default(),
        "hasKey": has,
        "keyHint": hint,
        "defaults": defaults,
    })
}

/// Stores everything but the keys (ai_set_key does those).
#[tauri::command]
pub fn ai_set_settings(app: AppHandle, settings: Value) -> Value {
    let mut cfg = read_config(&app);
    let mut ai = ai_cfg(&cfg);
    if let Some(p) = settings["provider"].as_str().and_then(valid_provider) {
        ai["provider"] = json!(p);
    }
    for field in ["models", "baseUrls"] {
        if !ai[field].is_object() {
            ai[field] = json!({});
        }
        if let Some(obj) = settings[field].as_object() {
            for (p, v) in obj {
                if valid_provider(p).is_some() {
                    ai[field][p] = json!(v.as_str().unwrap_or("").trim());
                }
            }
        }
    }
    if let Some(e) = settings["effort"].as_str() {
        if ["", "low", "medium", "high", "xhigh", "max"].contains(&e) {
            ai["effort"] = json!(e);
        }
    }
    if let Some(n) = settings["maxSteps"].as_u64() {
        ai["maxSteps"] = json!(n.clamp(1, 200));
    }
    if let Some(n) = settings["maxOutput"].as_u64() {
        ai["maxOutput"] = json!(if n == 0 { 0 } else { n.clamp(1024, 200_000) });
    }
    if let Some(n) = settings["autoContinue"].as_u64() {
        ai["autoContinue"] = json!(n.min(10));
    }
    if let Some(m) = settings["imageModel"].as_str() {
        ai["imageModel"] = json!(m.trim());
    }
    if let Some(c) = settings["cliPath"].as_str() {
        ai["cliPath"] = json!(c.trim());
    }
    if let Some(k) = settings["knowledgePath"].as_str() {
        ai["knowledgePath"] = json!(k.trim());
        crate::ai_kb::forget();
    }
    if let Some(dirs) = settings["skillDirs"].as_array() {
        let mut list: Vec<&str> = Vec::new();
        for d in dirs.iter().filter_map(Value::as_str).map(str::trim).filter(|d| !d.is_empty()) {
            if !list.contains(&d) {
                list.push(d);
            }
        }
        ai["skillDirs"] = json!(list);
    }
    cfg["ai"] = ai;
    write_config(&app, &cfg);
    ai_get_settings(app)
}

/// Stores (or with an empty key, removes) a provider's API key.
#[tauri::command]
pub fn ai_set_key(app: AppHandle, provider: String, key: String) -> Value {
    let Some(p) = valid_provider(&provider) else { return ai_get_settings(app) };
    let mut cfg = read_config(&app);
    let mut ai = ai_cfg(&cfg);
    if !ai["keys"].is_object() {
        ai["keys"] = json!({});
    }
    ai["keys"][p] = json!(key.trim());
    cfg["ai"] = ai;
    write_config(&app, &cfg);
    ai_get_settings(app)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        // a pro model can reason for minutes without sending anything
        .read_timeout(Duration::from_secs(900))
        .build()
        .map_err(|e| e.to_string())
}

fn auth(req: reqwest::RequestBuilder, provider: &str, key: &str) -> reqwest::RequestBuilder {
    if provider == "anthropic" {
        req.header("x-api-key", key).header("anthropic-version", "2023-06-01")
    } else {
        req.bearer_auth(key)
    }
}

fn api_error(status: u16, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().or(v["message"].as_str()).map(str::to_string))
        .unwrap_or_else(|| body.chars().take(400).collect());
    format!("HTTP {status}: {msg}")
}

/// The provider's model ids (GET /models), newest first as the API gives them. `key`: check this
/// key instead of the stored one (the settings' validate button); `kind` "image": OpenAI's image models.
#[tauri::command]
pub async fn ai_list_models(app: AppHandle, provider: String, key: Option<String>, kind: Option<String>) -> Result<Vec<String>, String> {
    let p = valid_provider(&provider).ok_or("provider")?;
    let ai = ai_cfg(&read_config(&app));
    if p == CLI {
        let cfg = cli_config(&app, &ai, String::new())?;
        return tauri::async_runtime::spawn_blocking(move || ai_cli::models(&cfg)).await.map_err(|e| e.to_string())?;
    }
    let key = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()).unwrap_or_else(|| key_of(&ai, p));
    if key.is_empty() {
        return Err("noKey".into());
    }
    let client = http_client()?;
    let url = format!("{}/models{}", base_url(&ai, p), if p == "anthropic" { "?limit=100" } else { "" });
    let resp = auth(client.get(url), p, &key).send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if !(200..300).contains(&status) {
        return Err(api_error(status, &body));
    }
    let v: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let mut ids: Vec<String> =
        v["data"].as_array().map(|a| a.iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    if p == "openai" && kind.as_deref() == Some("image") {
        ids.retain(|id| id.contains("image") || id.starts_with("dall-e"));
        ids.sort_by(|a, b| b.cmp(a));
        return Ok(ids);
    }
    if p == "openai" {
        ids.retain(|id| openai_agent_model(id));
        ids.sort_by(|a, b| b.cmp(a));
    }
    let bad = unusable_models(&ai, p);
    ids.retain(|id| !bad.contains(id));
    Ok(ids)
}

/// An OpenAI model the agent can drive: text in and out with function tools on the Responses API.
/// Left out: the non-text models, the completions-only ones (instruct, davinci, babbage), the ones
/// without function tools (chatgpt-*, o1-mini / o1-preview, search, deep research, computer use)
/// and the old ones whose context (gpt-3.5, gpt-4 8k) the system prompt and the tools do not fit in.
fn openai_agent_model(id: &str) -> bool {
    let chat = id.starts_with("gpt-") || id.starts_with("codex") || (id.starts_with('o') && id[1..].starts_with(|c: char| c.is_ascii_digit()));
    let excluded = [
        "embedding", "audio", "tts", "whisper", "image", "dall-e", "realtime", "transcribe", "diarize", "moderation", "search",
        "instruct", "davinci", "babbage", "computer-use", "deep-research", "o1-mini", "o1-preview", "gpt-3.5",
    ];
    let old_gpt4 = id == "gpt-4" || id.starts_with("gpt-4-0") || id.starts_with("gpt-4-32k");
    chat && !old_gpt4 && !excluded.iter().any(|w| id.contains(w))
}

/// The models that failed for good in a chat (not a chat model, no function tools …), per provider.
fn unusable_models(ai: &Value, provider: &str) -> Vec<String> {
    ai["unusableModels"][provider].as_array().into_iter().flatten().filter_map(|m| m.as_str().map(str::to_string)).collect()
}

/// An error that says the model itself cannot do this (and never will), not a passing one.
fn model_unusable_error(error: &str) -> bool {
    let e = error.to_lowercase();
    let status_ok = e.starts_with("http 400") || e.starts_with("http 404");
    let about_model = ["not a chat model", "not supported", "does not support", "does not exist", "do not have access", "unsupported model"]
        .iter()
        .any(|w| e.contains(w));
    // an input the model refuses (an image, a too large limit) is not the model's fault for every request
    let about_input = ["image", "max_tokens", "max_output", "context", "too long", "rate limit"].iter().any(|w| e.contains(w));
    status_ok && about_model && !about_input
}

fn remember_unusable(app: &AppHandle, provider: &str, model: &str) {
    let mut cfg = read_config(app);
    let mut ai = ai_cfg(&cfg);
    let mut list = unusable_models(&ai, provider);
    if list.iter().any(|m| m == model) {
        return;
    }
    list.push(model.to_string());
    if !ai["unusableModels"].is_object() {
        ai["unusableModels"] = json!({});
    }
    ai["unusableModels"][provider] = json!(list);
    // the stored choice goes back to the default model
    if ai["models"][provider].as_str() == Some(model) {
        ai["models"][provider] = json!("");
    }
    cfg["ai"] = ai;
    write_config(app, &cfg);
}

// ── image generation (OpenAI) ────────────────────────────────────────────────

/// The image model: the config's `ai.imageModel`, else gpt-image-1.
fn image_model(ai: &Value) -> String {
    ai["imageModel"].as_str().map(str::trim).filter(|m| !m.is_empty()).unwrap_or("gpt-image-1").to_string()
}

/// One picture from a text prompt with the user's OpenAI key: the PNG as base64.
/// Landscape (closest to the C64's 320×200); quality low / medium / high.
#[tauri::command]
pub async fn ai_generate_image(app: AppHandle, prompt: String, quality: Option<String>) -> Result<Value, String> {
    let ai = ai_cfg(&read_config(&app));
    let key = key_of(&ai, "openai");
    if key.is_empty() {
        return Err("noOpenAiKey".into());
    }
    let quality = match quality.as_deref() {
        Some("low") => "low",
        Some("high") => "high",
        _ => "medium",
    };
    let model = image_model(&ai);
    let body = json!({ "model": model, "prompt": prompt, "size": "1536x1024", "quality": quality, "n": 1 });
    let url = format!("{}/images/generations", base_url(&ai, "openai"));
    let resp = auth(http_client()?.post(url), "openai", &key).header("content-type", "application/json").body(body.to_string()).send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !(200..300).contains(&status) {
        return Err(api_error(status, &text));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let png = v["data"][0]["b64_json"].as_str().ok_or("The image API returned no picture.")?;
    Ok(json!({ "png": png, "model": model, "revisedPrompt": v["data"][0]["revised_prompt"] }))
}

// ── chat history: one JSON file per conversation in <app config>/ai-chats ──────

fn chats_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path().app_config_dir().map(|d| d.join("ai-chats")).map_err(|e| e.to_string())
}

fn chat_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The saved conversations, newest first: [{id, title, updated, count, usage}].
#[tauri::command]
pub fn ai_chat_list(app: AppHandle) -> Vec<Value> {
    let Ok(dir) = chats_dir(&app) else { return Vec::new() };
    let mut out: Vec<Value> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if path.extension().and_then(|x| x.to_str()) != Some("json") {
                return None;
            }
            let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
            Some(json!({
                "id": path.file_stem()?.to_str()?,
                "title": v["title"].as_str().unwrap_or(""),
                "updated": v["updated"].as_u64().unwrap_or(0),
                "count": v["messages"].as_array().map(|m| m.len()).unwrap_or(0),
                "usage": v["usage"],
            }))
        })
        .collect();
    out.sort_by(|a, b| b["updated"].as_u64().cmp(&a["updated"].as_u64()));
    out
}

#[tauri::command]
pub fn ai_chat_load(app: AppHandle, id: String) -> Result<Value, String> {
    if !chat_id_ok(&id) {
        return Err("id".into());
    }
    let text = std::fs::read_to_string(chats_dir(&app)?.join(format!("{id}.json"))).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_chat_save(app: AppHandle, id: String, chat: Value) -> Result<(), String> {
    if !chat_id_ok(&id) {
        return Err("id".into());
    }
    let dir = chats_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{id}.json")), chat.to_string()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_chat_delete(app: AppHandle, id: String) -> Result<(), String> {
    if !chat_id_ok(&id) {
        return Err("id".into());
    }
    let path = chats_dir(&app)?.join(format!("{id}.json"));
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ── cancel ───────────────────────────────────────────────────────────────────

static CANCELLED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn is_cancelled(id: &str) -> bool {
    CANCELLED.lock().map(|s| s.as_ref().is_some_and(|s| s.contains(id))).unwrap_or(false)
}

fn clear_cancel(id: &str) {
    if let Ok(mut s) = CANCELLED.lock() {
        if let Some(set) = s.as_mut() {
            set.remove(id);
        }
    }
}

#[tauri::command]
pub fn ai_cancel(id: String) {
    if let Ok(mut s) = CANCELLED.lock() {
        s.get_or_insert_with(HashSet::new).insert(id);
    }
}

// ── one turn ─────────────────────────────────────────────────────────────────

struct Turn {
    id: String,
    provider: &'static str,
    model: String,
    key: String,
    base: String,
    effort: String,
    // the settings' output limit, 0 = automatic
    max_out: u64,
}

fn emit(app: &AppHandle, id: &str, kind: &str, text: &str) {
    let _ = app.emit("ai-stream", json!({ "id": id, "kind": kind, "text": text }));
}

/// One model turn: {id, provider?, model?, system, messages, tools} → streams `ai-stream` events
/// ({id, kind: text | thinking | tool, text}) and returns
/// {ok, provider, model, content, raw, stopReason, usage: {input, output, cacheRead, cacheWrite}} or {ok: false, error}.
#[tauri::command]
pub async fn ai_chat(app: AppHandle, request: Value) -> Value {
    let id = request["id"].as_str().unwrap_or("ai").to_string();
    let ai = ai_cfg(&read_config(&app));
    let provider = request["provider"]
        .as_str()
        .and_then(valid_provider)
        .or_else(|| ai["provider"].as_str().and_then(valid_provider))
        .unwrap_or("anthropic");
    if provider == CLI {
        return cli_chat(app, id, &ai, request).await;
    }
    let key = key_of(&ai, provider);
    if key.is_empty() {
        return json!({ "ok": false, "error": "noKey", "provider": provider });
    }
    let model = request["model"].as_str().filter(|m| !m.trim().is_empty()).map(str::to_string).unwrap_or_else(|| model_of(&ai, provider));
    let turn = Turn {
        id: id.clone(),
        provider,
        base: base_url(&ai, provider),
        effort: ai["effort"].as_str().unwrap_or("high").to_string(),
        max_out: ai["maxOutput"].as_u64().unwrap_or(0),
        model,
        key,
    };
    clear_cancel(&id);
    let result = if provider == "anthropic" {
        anthropic_turn(&app, &turn, &request).await
    } else if provider == "openai" {
        responses_turn(&app, &turn, &request).await
    } else {
        openai_turn(&app, &turn, &request).await
    };
    clear_cancel(&id);
    match result {
        Ok(mut v) => {
            v["ok"] = json!(true);
            v["provider"] = json!(provider);
            v
        }
        Err(e) => {
            let mut v = json!({ "ok": false, "error": e, "provider": provider });
            if model_unusable_error(&e) {
                remember_unusable(&app, provider, &turn.model);
                v["unusableModel"] = json!(turn.model);
            }
            v
        }
    }
}

async fn cli_chat(app: AppHandle, id: String, ai: &Value, request: Value) -> Value {
    let model = request["model"].as_str().map(str::trim).filter(|m| !m.is_empty()).map(str::to_string).unwrap_or_else(|| model_of(ai, CLI));
    clear_cancel(&id);
    let result = match cli_config(&app, ai, model) {
        Ok(cfg) => {
            let id = id.clone();
            tauri::async_runtime::spawn_blocking(move || ai_cli::turn(&cfg, &request, &mut |kind, text| emit(&app, &id, kind, text), &|| is_cancelled(&id)))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
        }
        Err(e) => Err(e),
    };
    clear_cancel(&id);
    match result {
        Ok(mut v) => {
            v["ok"] = json!(true);
            v["provider"] = json!(CLI);
            v
        }
        Err(e) => json!({ "ok": false, "error": e, "provider": CLI }),
    }
}

/// Server-sent events: feeds the response chunks, calls `on_event(data)` for every complete event.
async fn read_sse<F>(turn: &Turn, mut resp: reqwest::Response, mut on_event: F) -> Result<(), String>
where
    F: FnMut(&str) -> Result<bool, String>,
{
    let mut buf = String::new();
    loop {
        if is_cancelled(&turn.id) {
            return Err("cancelled".into());
        }
        let chunk = match resp.chunk().await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(e) => return Err(e.to_string()),
        };
        buf.push_str(&String::from_utf8_lossy(&chunk));
        if buf.contains('\r') {
            buf = buf.replace("\r\n", "\n");
        }
        while let Some(end) = buf.find("\n\n") {
            let event: String = buf.drain(..end + 2).collect();
            let data: Vec<&str> = event.lines().filter_map(|l| l.strip_prefix("data:")).map(str::trim_start).collect();
            if data.is_empty() {
                continue;
            }
            if !on_event(&data.join("\n"))? {
                return Ok(());
            }
        }
    }
    Ok(())
}

// DeepSeek's output limit: what the request asks for. Newer models allow far more than the old
// 8192; one that refuses the larger value is retried with 8192 and remembered (per run of VA).
const DEEPSEEK_SAFE_MAX: u64 = 8192;
static DEEPSEEK_MAX: Mutex<Option<std::collections::HashMap<String, u64>>> = Mutex::new(None);

fn deepseek_max_tokens(model: &str) -> u64 {
    if let Some(n) = DEEPSEEK_MAX.lock().ok().and_then(|m| m.as_ref().and_then(|m| m.get(model).copied())) {
        return n;
    }
    if model.contains("reasoner") { 65536 } else { 32768 }
}

fn deepseek_remember_max(model: &str, n: u64) {
    if let Ok(mut m) = DEEPSEEK_MAX.lock() {
        m.get_or_insert_with(Default::default).insert(model.to_string(), n);
    }
}

async fn post_stream(turn: &Turn, url: &str, body: &Value, extra: &[(&str, &str)]) -> Result<reqwest::Response, (u16, String)> {
    let client = http_client().map_err(|e| (0, e))?;
    let mut req = auth(client.post(url), turn.provider, &turn.key).header("content-type", "application/json");
    for (k, v) in extra {
        req = req.header(*k, *v);
    }
    let resp = req.body(body.to_string()).send().await.map_err(|e| (0, e.to_string()))?;
    let status = resp.status().as_u16();
    if (200..300).contains(&status) {
        return Ok(resp);
    }
    let text = resp.text().await.unwrap_or_default();
    Err((status, api_error(status, &text)))
}

// ── Anthropic ────────────────────────────────────────────────────────────────

/// Adaptive thinking and effort: the models from the 4.6 generation on.
fn anthropic_modern(model: &str) -> bool {
    ["claude-opus-5", "claude-sonnet-5", "claude-haiku-5", "claude-fable-5", "claude-mythos-5", "claude-opus-4-6", "claude-opus-4-7", "claude-opus-4-8", "claude-sonnet-4-6"]
        .iter()
        .any(|p| model.starts_with(p))
}

/// The server-side refusal fallback (`fallbacks: "default"`).
fn anthropic_fallbacks(model: &str) -> bool {
    ["claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-fable-5-2"].iter().any(|p| model.starts_with(p))
}

pub(crate) fn anthropic_user_block(b: &Value) -> Option<Value> {
    match b["type"].as_str()? {
        "text" => Some(json!({ "type": "text", "text": b["text"].as_str().unwrap_or("") })),
        "tool_result" => {
            let mut content = vec![json!({ "type": "text", "text": b["content"].as_str().unwrap_or("") })];
            for img in b["images"].as_array().into_iter().flatten() {
                content.push(json!({ "type": "image", "source": { "type": "base64", "media_type": img["media_type"], "data": img["data"] } }));
            }
            Some(json!({
                "type": "tool_result",
                "tool_use_id": b["tool_use_id"],
                "content": content,
                "is_error": b["is_error"].as_bool().unwrap_or(false),
            }))
        }
        "image" => Some(json!({ "type": "image", "source": { "type": "base64", "media_type": b["media_type"], "data": b["data"] } })),
        _ => None,
    }
}

fn anthropic_messages(messages: &[Value]) -> Vec<Value> {
    messages
        .iter()
        .filter_map(|m| {
            let role = m["role"].as_str()?;
            let blocks = m["content"].as_array().cloned().unwrap_or_default();
            if role == "assistant" {
                if m["provider"] == "anthropic" && m["raw"].is_array() {
                    return Some(json!({ "role": "assistant", "content": m["raw"] }));
                }
                let content: Vec<Value> = blocks
                    .iter()
                    .filter_map(|b| match b["type"].as_str()? {
                        "text" if !b["text"].as_str().unwrap_or("").is_empty() => Some(json!({ "type": "text", "text": b["text"] })),
                        "tool_use" => Some(json!({ "type": "tool_use", "id": b["id"], "name": b["name"], "input": b["input"] })),
                        _ => None,
                    })
                    .collect();
                if content.is_empty() {
                    return None;
                }
                return Some(json!({ "role": "assistant", "content": content }));
            }
            let content: Vec<Value> = blocks.iter().filter_map(anthropic_user_block).collect();
            if content.is_empty() { None } else { Some(json!({ "role": "user", "content": content })) }
        })
        .collect()
}

fn anthropic_body(turn: &Turn, request: &Value, full: bool) -> Value {
    let modern = anthropic_modern(&turn.model);
    let mut tools: Vec<Value> = request["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| {
            let mut tool = json!({ "name": t["name"], "description": t["description"], "input_schema": t["input_schema"] });
            if full {
                tool["eager_input_streaming"] = json!(true);
            }
            tool
        })
        .collect();
    if let Some(last) = tools.last_mut() {
        last["cache_control"] = json!({ "type": "ephemeral" });
    }
    let messages = anthropic_messages(request["messages"].as_array().map(Vec::as_slice).unwrap_or(&[]));
    let mut body = json!({
        "model": turn.model,
        "max_tokens": if turn.max_out > 0 { turn.max_out } else if modern { 64000 } else { 32000 },
        "stream": true,
        "system": [{ "type": "text", "text": request["system"].as_str().unwrap_or(""), "cache_control": { "type": "ephemeral" } }],
        "messages": messages,
        "cache_control": { "type": "ephemeral" },
    });
    if !tools.is_empty() {
        body["tools"] = json!(tools);
    }
    if modern {
        body["thinking"] = json!({ "type": "adaptive", "display": "summarized" });
        if !turn.effort.is_empty() {
            body["output_config"] = json!({ "effort": turn.effort });
        }
    }
    if full && anthropic_fallbacks(&turn.model) {
        body["fallbacks"] = json!("default");
    }
    body
}

async fn anthropic_turn(app: &AppHandle, turn: &Turn, request: &Value) -> Result<Value, String> {
    let url = format!("{}/messages", turn.base);
    let full = anthropic_body(turn, request, true);
    let beta = [("anthropic-beta", "server-side-fallback-2026-07-01")];
    let extra: &[(&str, &str)] = if full.get("fallbacks").is_some() { &beta } else { &[] };
    let resp = match post_stream(turn, &url, &full, extra).await {
        Ok(r) => r,
        // an older endpoint / proxy that does not know the optional fields: once more without them
        Err((400, e)) if e.contains("fallback") || e.contains("eager_input_streaming") => {
            post_stream(turn, &url, &anthropic_body(turn, request, false), &[]).await.map_err(|(_, e)| e)?
        }
        Err((_, e)) => return Err(e),
    };

    let mut stream = AnthropicStream::new(&turn.model);
    read_sse(turn, resp, |data| {
        let Ok(ev) = serde_json::from_str::<Value>(data) else { return Ok(true) };
        stream.event(&ev, &mut |kind, text| emit(app, &turn.id, kind, text))
    })
    .await?;
    Ok(stream.finish())
}

/// A message built from the Messages API's stream events (the API's own, or the CLI's `stream_event`s).
pub(crate) struct AnthropicStream {
    blocks: Vec<Value>,
    partial: Vec<String>,
    stop: String,
    model: String,
    usage: Value,
}

impl AnthropicStream {
    pub(crate) fn new(model: &str) -> Self {
        AnthropicStream {
            blocks: Vec::new(),
            partial: Vec::new(),
            stop: String::new(),
            model: model.to_string(),
            usage: json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }),
        }
    }

    /// false: the message is complete.
    pub(crate) fn event(&mut self, ev: &Value, emit: &mut dyn FnMut(&str, &str)) -> Result<bool, String> {
        match ev["type"].as_str().unwrap_or("") {
            "message_start" => {
                let u = &ev["message"]["usage"];
                self.usage["input"] = json!(u["input_tokens"].as_u64().unwrap_or(0));
                self.usage["cacheRead"] = json!(u["cache_read_input_tokens"].as_u64().unwrap_or(0));
                self.usage["cacheWrite"] = json!(u["cache_creation_input_tokens"].as_u64().unwrap_or(0));
                self.usage["output"] = json!(u["output_tokens"].as_u64().unwrap_or(0));
                if let Some(m) = ev["message"]["model"].as_str() {
                    self.model = m.to_string();
                }
            }
            "content_block_start" => {
                let i = ev["index"].as_u64().unwrap_or(0) as usize;
                while self.blocks.len() <= i {
                    self.blocks.push(Value::Null);
                    self.partial.push(String::new());
                }
                let block = ev["content_block"].clone();
                if block["type"] == "tool_use" {
                    emit("tool", block["name"].as_str().unwrap_or(""));
                }
                self.blocks[i] = block;
            }
            "content_block_delta" => {
                let i = ev["index"].as_u64().unwrap_or(0) as usize;
                if i >= self.blocks.len() {
                    return Ok(true);
                }
                let d = &ev["delta"];
                let append = |b: &mut Value, field: &str, s: &str| {
                    let cur = b[field].as_str().unwrap_or("").to_string();
                    b[field] = json!(cur + s);
                };
                match d["type"].as_str().unwrap_or("") {
                    "text_delta" => {
                        let s = d["text"].as_str().unwrap_or("");
                        append(&mut self.blocks[i], "text", s);
                        emit("text", s);
                    }
                    "thinking_delta" => {
                        let s = d["thinking"].as_str().unwrap_or("");
                        append(&mut self.blocks[i], "thinking", s);
                        emit("thinking", s);
                    }
                    "signature_delta" => append(&mut self.blocks[i], "signature", d["signature"].as_str().unwrap_or("")),
                    "input_json_delta" => self.partial[i].push_str(d["partial_json"].as_str().unwrap_or("")),
                    _ => {}
                }
            }
            "content_block_stop" => {
                let i = ev["index"].as_u64().unwrap_or(0) as usize;
                if i < self.blocks.len() && self.blocks[i]["type"] == "tool_use" {
                    let text = self.partial[i].trim();
                    if !text.is_empty() {
                        match serde_json::from_str::<Value>(text) {
                            Ok(v) if v.is_object() => self.blocks[i]["input"] = v,
                            _ => {
                                self.blocks[i]["input"] = json!({});
                                self.blocks[i]["_invalid"] = json!(true);
                            }
                        }
                    }
                }
            }
            "message_delta" => {
                if let Some(s) = ev["delta"]["stop_reason"].as_str() {
                    self.stop = s.to_string();
                }
                if let Some(n) = ev["usage"]["output_tokens"].as_u64() {
                    self.usage["output"] = json!(n);
                }
            }
            "message_stop" => return Ok(false),
            "error" => {
                return Err(ev["error"]["message"].as_str().unwrap_or("stream error").to_string());
            }
            _ => {}
        }
        Ok(true)
    }

    /// {model, content, raw, stopReason, usage}
    pub(crate) fn finish(self) -> Value {
        let mut content = Vec::new();
        let mut raw = Vec::new();
        for mut b in self.blocks.into_iter().filter(|b| !b.is_null()) {
            let invalid = b.as_object_mut().and_then(|o| o.remove("_invalid")).is_some();
            match b["type"].as_str().unwrap_or("") {
                "text" => content.push(json!({ "type": "text", "text": b["text"] })),
                "thinking" => content.push(json!({ "type": "thinking", "text": b["thinking"] })),
                "tool_use" => {
                    let mut t = json!({ "type": "tool_use", "id": b["id"], "name": b["name"], "input": b["input"] });
                    if invalid {
                        t["invalid"] = json!(true);
                    }
                    content.push(t);
                }
                _ => {}
            }
            raw.push(b);
        }
        json!({ "model": self.model, "content": content, "raw": raw, "stopReason": self.stop, "usage": self.usage })
    }
}

// ── OpenAI-compatible (OpenAI, DeepSeek) ─────────────────────────────────────

fn openai_messages(provider: &str, system: &str, messages: &[Value]) -> Vec<Value> {
    let vision = provider != "deepseek";
    let mut out = vec![json!({ "role": "system", "content": system })];
    for m in messages {
        let blocks = m["content"].as_array().cloned().unwrap_or_default();
        if m["role"] == "assistant" {
            let own = m["provider"] == "openai" || m["provider"] == "deepseek";
            if own && m["raw"].is_object() {
                let mut raw = m["raw"].clone();
                if provider != "deepseek" {
                    if let Some(o) = raw.as_object_mut() {
                        o.remove("reasoning_content");
                    }
                }
                out.push(raw);
                continue;
            }
            let text: String = blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n");
            let calls: Vec<Value> = blocks
                .iter()
                .filter(|b| b["type"] == "tool_use")
                .map(|b| json!({ "id": b["id"], "type": "function", "function": { "name": b["name"], "arguments": b["input"].to_string() } }))
                .collect();
            let mut msg = json!({ "role": "assistant", "content": if text.is_empty() { Value::Null } else { json!(text) } });
            if !calls.is_empty() {
                msg["tool_calls"] = json!(calls);
            }
            out.push(msg);
            continue;
        }
        // user: the tool results first (they must follow the assistant's tool calls), then text / images
        let mut parts: Vec<Value> = Vec::new();
        for b in &blocks {
            match b["type"].as_str().unwrap_or("") {
                "tool_result" => {
                    out.push(json!({ "role": "tool", "tool_call_id": b["tool_use_id"], "content": b["content"].as_str().unwrap_or("") }));
                    for img in b["images"].as_array().into_iter().flatten() {
                        if vision {
                            parts.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", img["media_type"].as_str().unwrap_or("image/png"), img["data"].as_str().unwrap_or("")) } }));
                        }
                    }
                }
                "text" => parts.push(json!({ "type": "text", "text": b["text"] })),
                "image" if vision => parts.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", b["media_type"].as_str().unwrap_or("image/png"), b["data"].as_str().unwrap_or("")) } })),
                _ => {}
            }
        }
        if parts.is_empty() {
            continue;
        }
        if parts.iter().all(|p| p["type"] == "text") {
            let text: Vec<&str> = parts.iter().filter_map(|p| p["text"].as_str()).collect();
            out.push(json!({ "role": "user", "content": text.join("\n") }));
        } else {
            out.push(json!({ "role": "user", "content": parts }));
        }
    }
    out
}

async fn openai_turn(app: &AppHandle, turn: &Turn, request: &Value) -> Result<Value, String> {
    let messages = openai_messages(turn.provider, request["system"].as_str().unwrap_or(""), request["messages"].as_array().map(Vec::as_slice).unwrap_or(&[]));
    let tools: Vec<Value> = request["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| json!({ "type": "function", "function": { "name": t["name"], "description": t["description"], "parameters": t["input_schema"] } }))
        .collect();
    let mut body = json!({
        "model": turn.model,
        "messages": messages,
        "stream": true,
        "stream_options": { "include_usage": true },
    });
    if !tools.is_empty() {
        body["tools"] = json!(tools);
    }
    let limit = if turn.provider == "deepseek" { deepseek_max_tokens(&turn.model) } else { 0 };
    if turn.max_out > 0 {
        body[if turn.provider == "deepseek" { "max_tokens" } else { "max_completion_tokens" }] = json!(turn.max_out);
    } else if limit > 0 {
        body["max_tokens"] = json!(limit);
    }
    let url = format!("{}/chat/completions", turn.base);
    let resp = match post_stream(turn, &url, &body, &[]).await {
        Ok(r) => r,
        // a model with a smaller output range: retry with the classic limit, and remember it
        Err((400, e)) if turn.max_out == 0 && limit > DEEPSEEK_SAFE_MAX && e.to_lowercase().contains("max_tokens") => {
            deepseek_remember_max(&turn.model, DEEPSEEK_SAFE_MAX);
            body["max_tokens"] = json!(DEEPSEEK_SAFE_MAX);
            post_stream(turn, &url, &body, &[]).await.map_err(|(_, e)| e)?
        }
        Err((_, e)) => return Err(e),
    };

    let mut text = String::new();
    let mut reasoning = String::new();
    // index → (id, name, arguments)
    let mut calls: Vec<(String, String, String)> = Vec::new();
    let mut finish = String::new();
    let mut model = turn.model.clone();
    let mut usage = json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 });
    read_sse(turn, resp, |data| {
        if data.trim() == "[DONE]" {
            return Ok(false);
        }
        let Ok(ev) = serde_json::from_str::<Value>(data) else { return Ok(true) };
        if let Some(e) = ev["error"]["message"].as_str() {
            return Err(e.to_string());
        }
        if let Some(m) = ev["model"].as_str() {
            model = m.to_string();
        }
        if ev["usage"].is_object() {
            let u = &ev["usage"];
            let cached = u["prompt_tokens_details"]["cached_tokens"].as_u64().or(u["prompt_cache_hit_tokens"].as_u64()).unwrap_or(0);
            usage["input"] = json!(u["prompt_tokens"].as_u64().unwrap_or(0).saturating_sub(cached));
            usage["cacheRead"] = json!(cached);
            usage["output"] = json!(u["completion_tokens"].as_u64().unwrap_or(0));
        }
        let choice = &ev["choices"][0];
        let d = &choice["delta"];
        if let Some(s) = d["content"].as_str() {
            text.push_str(s);
            emit(app, &turn.id, "text", s);
        }
        if let Some(s) = d["reasoning_content"].as_str() {
            reasoning.push_str(s);
            emit(app, &turn.id, "thinking", s);
        }
        for c in d["tool_calls"].as_array().into_iter().flatten() {
            let i = c["index"].as_u64().unwrap_or(calls.len() as u64) as usize;
            while calls.len() <= i {
                calls.push(Default::default());
            }
            if let Some(id) = c["id"].as_str() {
                calls[i].0 = id.to_string();
            }
            if let Some(n) = c["function"]["name"].as_str() {
                if calls[i].1.is_empty() {
                    emit(app, &turn.id, "tool", n);
                }
                calls[i].1.push_str(n);
            }
            if let Some(a) = c["function"]["arguments"].as_str() {
                calls[i].2.push_str(a);
            }
        }
        if let Some(f) = choice["finish_reason"].as_str() {
            finish = f.to_string();
        }
        Ok(true)
    })
    .await?;

    let mut content = Vec::new();
    if !reasoning.is_empty() {
        content.push(json!({ "type": "thinking", "text": reasoning }));
    }
    if !text.is_empty() {
        content.push(json!({ "type": "text", "text": text }));
    }
    let mut raw_calls = Vec::new();
    for (i, (id, name, args)) in calls.into_iter().enumerate() {
        let id = if id.is_empty() { format!("call_{i}") } else { id };
        let parsed = if args.trim().is_empty() { Some(json!({})) } else { serde_json::from_str::<Value>(&args).ok().filter(Value::is_object) };
        let mut t = json!({ "type": "tool_use", "id": id, "name": name, "input": parsed.clone().unwrap_or(json!({})) });
        if parsed.is_none() {
            t["invalid"] = json!(true);
        }
        content.push(t);
        raw_calls.push(json!({ "id": id, "type": "function", "function": { "name": name, "arguments": if args.is_empty() { "{}".to_string() } else { args } } }));
    }
    let mut raw = json!({ "role": "assistant", "content": if text.is_empty() { Value::Null } else { json!(text) } });
    if !raw_calls.is_empty() {
        raw["tool_calls"] = json!(raw_calls);
    }
    if turn.provider == "deepseek" && !reasoning.is_empty() {
        raw["reasoning_content"] = json!(reasoning);
    }
    let stop = match finish.as_str() {
        "tool_calls" | "function_call" => "tool_use",
        "length" => "max_tokens",
        "content_filter" => "refusal",
        _ if !raw_calls.is_empty() => "tool_use",
        _ => "end_turn",
    };
    Ok(json!({ "model": model, "content": content, "raw": raw, "stopReason": stop, "usage": usage }))
}

// ── OpenAI Responses API ─────────────────────────────────────────────────────

fn data_url(b: &Value) -> String {
    format!("data:{};base64,{}", b["media_type"].as_str().unwrap_or("image/png"), b["data"].as_str().unwrap_or(""))
}

/// The conversation as Responses input items. An OpenAI assistant message whose `raw` is the
/// item list of an earlier response (reasoning with encrypted content, message, function calls)
/// is replayed; anything else is rebuilt from `content`.
fn responses_input(messages: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for m in messages {
        let blocks = m["content"].as_array().cloned().unwrap_or_default();
        if m["role"] == "assistant" {
            if m["provider"] == "openai" {
                if let Some(items) = m["raw"].as_array() {
                    for it in items {
                        let mut it = it.clone();
                        // with store = false only the reasoning items may carry their id
                        if it["type"] != "reasoning" {
                            if let Some(o) = it.as_object_mut() {
                                o.remove("id");
                                o.remove("status");
                            }
                        }
                        out.push(it);
                    }
                    continue;
                }
            }
            let text: String = blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n");
            if !text.is_empty() {
                out.push(json!({ "role": "assistant", "content": text }));
            }
            for b in blocks.iter().filter(|b| b["type"] == "tool_use") {
                out.push(json!({ "type": "function_call", "call_id": b["id"], "name": b["name"], "arguments": b["input"].to_string() }));
            }
            continue;
        }
        let mut parts: Vec<Value> = Vec::new();
        for b in &blocks {
            match b["type"].as_str().unwrap_or("") {
                "tool_result" => {
                    out.push(json!({ "type": "function_call_output", "call_id": b["tool_use_id"], "output": b["content"].as_str().unwrap_or("") }));
                    for img in b["images"].as_array().into_iter().flatten() {
                        parts.push(json!({ "type": "input_image", "image_url": data_url(img) }));
                    }
                }
                "text" => parts.push(json!({ "type": "input_text", "text": b["text"] })),
                "image" => parts.push(json!({ "type": "input_image", "image_url": data_url(b) })),
                _ => {}
            }
        }
        if !parts.is_empty() {
            out.push(json!({ "role": "user", "content": parts }));
        }
    }
    out
}

fn responses_effort(effort: &str) -> &str {
    match effort {
        "max" => "xhigh",
        e => e,
    }
}

fn responses_body(turn: &Turn, request: &Value, reasoning: bool) -> Value {
    let tools: Vec<Value> = request["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| json!({ "type": "function", "name": t["name"], "description": t["description"], "parameters": t["input_schema"] }))
        .collect();
    let mut body = json!({
        "model": turn.model,
        "instructions": request["system"].as_str().unwrap_or(""),
        "input": responses_input(request["messages"].as_array().map(Vec::as_slice).unwrap_or(&[])),
        "stream": true,
        "store": false,
    });
    if !tools.is_empty() {
        body["tools"] = json!(tools);
    }
    if turn.max_out > 0 {
        body["max_output_tokens"] = json!(turn.max_out);
    }
    if reasoning {
        let mut r = json!({ "summary": "auto" });
        if !turn.effort.is_empty() {
            r["effort"] = json!(responses_effort(&turn.effort));
        }
        body["reasoning"] = r;
        body["include"] = json!(["reasoning.encrypted_content"]);
    }
    body
}

async fn responses_turn(app: &AppHandle, turn: &Turn, request: &Value) -> Result<Value, String> {
    let url = format!("{}/responses", turn.base);
    let resp = match post_stream(turn, &url, &responses_body(turn, request, true), &[]).await {
        Ok(r) => r,
        // a model without reasoning (gpt-4o …) or without this effort: again with the model's defaults
        Err((400, e)) if e.to_lowercase().contains("reasoning") => {
            post_stream(turn, &url, &responses_body(turn, request, false), &[]).await.map_err(|(_, e)| e)?
        }
        Err((_, e)) => return Err(e),
    };

    let mut items: Vec<Value> = Vec::new();
    let mut model = turn.model.clone();
    let mut usage = json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 });
    let mut incomplete = String::new();
    read_sse(turn, resp, |data| {
        let Ok(ev) = serde_json::from_str::<Value>(data) else { return Ok(true) };
        match ev["type"].as_str().unwrap_or("") {
            "response.output_text.delta" => emit(app, &turn.id, "text", ev["delta"].as_str().unwrap_or("")),
            "response.reasoning_summary_text.delta" => emit(app, &turn.id, "thinking", ev["delta"].as_str().unwrap_or("")),
            "response.reasoning_summary_part.done" => emit(app, &turn.id, "thinking", "\n\n"),
            "response.output_item.added" if ev["item"]["type"] == "function_call" => {
                emit(app, &turn.id, "tool", ev["item"]["name"].as_str().unwrap_or(""))
            }
            "response.output_item.done" => items.push(ev["item"].clone()),
            "response.completed" | "response.incomplete" => {
                let r = &ev["response"];
                if let Some(m) = r["model"].as_str() {
                    model = m.to_string();
                }
                let u = &r["usage"];
                let cached = u["input_tokens_details"]["cached_tokens"].as_u64().unwrap_or(0);
                usage["input"] = json!(u["input_tokens"].as_u64().unwrap_or(0).saturating_sub(cached));
                usage["cacheRead"] = json!(cached);
                usage["output"] = json!(u["output_tokens"].as_u64().unwrap_or(0));
                if let Some(why) = r["incomplete_details"]["reason"].as_str() {
                    incomplete = why.to_string();
                }
                return Ok(false);
            }
            "response.failed" => {
                return Err(ev["response"]["error"]["message"].as_str().unwrap_or("response failed").to_string());
            }
            "error" => {
                return Err(ev["message"].as_str().or(ev["error"]["message"].as_str()).unwrap_or("error").to_string());
            }
            _ => {}
        }
        Ok(true)
    })
    .await?;

    let mut content = Vec::new();
    let mut calls = 0;
    for it in &items {
        match it["type"].as_str().unwrap_or("") {
            "reasoning" => {
                let s: Vec<&str> = it["summary"].as_array().into_iter().flatten().filter_map(|p| p["text"].as_str()).collect();
                if !s.is_empty() {
                    content.push(json!({ "type": "thinking", "text": s.join("\n\n") }));
                }
            }
            "message" => {
                let s: String = it["content"].as_array().into_iter().flatten().filter_map(|p| p["text"].as_str().or(p["refusal"].as_str())).collect();
                if !s.is_empty() {
                    content.push(json!({ "type": "text", "text": s }));
                }
            }
            "function_call" => {
                calls += 1;
                let args = it["arguments"].as_str().unwrap_or("");
                let parsed = if args.trim().is_empty() { Some(json!({})) } else { serde_json::from_str::<Value>(args).ok().filter(Value::is_object) };
                let mut t = json!({ "type": "tool_use", "id": it["call_id"], "name": it["name"], "input": parsed.clone().unwrap_or(json!({})) });
                if parsed.is_none() {
                    t["invalid"] = json!(true);
                }
                content.push(t);
            }
            _ => {}
        }
    }
    let stop = match incomplete.as_str() {
        "max_output_tokens" => "max_tokens",
        "content_filter" => "refusal",
        _ if calls > 0 => "tool_use",
        _ => "end_turn",
    };
    Ok(json!({ "model": model, "content": content, "raw": items, "stopReason": stop, "usage": usage }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(provider: &'static str, model: &str) -> Turn {
        Turn { id: "t".into(), provider, model: model.into(), key: "k".into(), base: default_base(provider).into(), effort: "high".into(), max_out: 0 }
    }

    fn convo() -> Value {
        json!({
            "system": "sys",
            "tools": [{ "name": "read_file", "description": "d", "input_schema": { "type": "object", "properties": {} } }],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "hi" }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "ok" }, { "type": "tool_use", "id": "c1", "name": "read_file", "input": { "path": "a" } }] },
                { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "c1", "content": "body", "images": [{ "media_type": "image/png", "data": "AA==" }] }] }
            ]
        })
    }

    #[test]
    fn anthropic_body_caches_and_thinks_on_current_models() {
        let b = anthropic_body(&turn("anthropic", "claude-opus-5-5"), &convo(), true);
        assert_eq!(b["thinking"]["type"], "adaptive");
        assert_eq!(b["output_config"]["effort"], "high");
        assert_eq!(b["fallbacks"], "default");
        assert_eq!(b["tools"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(b["tools"][0]["eager_input_streaming"], true);
        assert_eq!(b["messages"][1]["content"][1]["type"], "tool_use");
        assert_eq!(b["messages"][2]["content"][0]["content"][1]["type"], "image");
        let old = anthropic_body(&turn("anthropic", "claude-haiku-4-5"), &convo(), false);
        assert!(old.get("thinking").is_none() && old.get("fallbacks").is_none());
    }

    #[test]
    fn anthropic_replays_its_own_raw_blocks() {
        let mut c = convo();
        c["messages"][1]["provider"] = json!("anthropic");
        c["messages"][1]["raw"] = json!([{ "type": "thinking", "thinking": "x", "signature": "s" }]);
        let b = anthropic_body(&turn("anthropic", "claude-opus-5-5"), &c, true);
        assert_eq!(b["messages"][1]["content"][0]["signature"], "s");
    }

    #[test]
    fn openai_messages_put_tool_results_after_the_calls() {
        let c = convo();
        let m = openai_messages("openai", "sys", c["messages"].as_array().unwrap());
        assert_eq!(m[0]["role"], "system");
        assert_eq!(m[2]["tool_calls"][0]["function"]["arguments"], "{\"path\":\"a\"}");
        assert_eq!(m[3]["role"], "tool");
        assert_eq!(m[4]["content"][0]["type"], "image_url");
        // DeepSeek has no vision: the image is left out
        let d = openai_messages("deepseek", "sys", c["messages"].as_array().unwrap());
        assert_eq!(d.len(), 4);
    }

    #[test]
    fn responses_body_uses_items_and_function_calls() {
        let b = responses_body(&turn("openai", "gpt-5.5-pro"), &convo(), true);
        assert_eq!(b["instructions"], "sys");
        assert_eq!(b["store"], false);
        assert_eq!(b["reasoning"]["effort"], "high");
        assert_eq!(b["tools"][0]["name"], "read_file");
        let i = &b["input"];
        assert_eq!(i[0]["content"][0]["type"], "input_text");
        assert_eq!(i[1]["role"], "assistant");
        assert_eq!(i[2]["type"], "function_call");
        assert_eq!(i[2]["arguments"], "{\"path\":\"a\"}");
        assert_eq!(i[3]["type"], "function_call_output");
        assert_eq!(i[3]["call_id"], "c1");
        assert_eq!(i[4]["content"][0]["type"], "input_image");
        assert!(responses_body(&turn("openai", "gpt-4o"), &convo(), false).get("reasoning").is_none());
    }

    #[test]
    fn responses_replays_its_own_items_without_ids() {
        let mut c = convo();
        c["messages"][1]["provider"] = json!("openai");
        c["messages"][1]["raw"] = json!([
            { "type": "reasoning", "id": "rs_1", "encrypted_content": "e", "summary": [] },
            { "type": "function_call", "id": "fc_1", "call_id": "c1", "name": "read_file", "arguments": "{}", "status": "completed" }
        ]);
        let i = responses_input(c["messages"].as_array().unwrap());
        assert_eq!(i[1]["id"], "rs_1");
        assert!(i[2].get("id").is_none() && i[2].get("status").is_none());
        assert_eq!(i[3]["type"], "function_call_output");
    }

    #[test]
    fn only_agent_capable_openai_models_are_listed() {
        for ok in ["gpt-5", "gpt-5.5-pro", "gpt-6-sol", "gpt-4o", "gpt-4.1-mini", "o3", "o4-mini", "codex-mini-latest", "gpt-5-codex"] {
            assert!(openai_agent_model(ok), "{ok}");
        }
        for bad in ["gpt-3.5-turbo-instruct", "gpt-4", "gpt-4-0613", "gpt-4o-audio-preview", "gpt-image-1", "o1-mini", "omni-moderation-latest",
            "gpt-4o-search-preview", "o3-deep-research", "computer-use-preview", "davinci-002", "gpt-4o-mini-tts", "text-embedding-3-large"] {
            assert!(!openai_agent_model(bad), "{bad}");
        }
    }

    #[test]
    fn unusable_errors_are_the_lasting_ones() {
        assert!(model_unusable_error("HTTP 404: This is not a chat model and thus not supported in the v1/chat/completions endpoint."));
        assert!(model_unusable_error("HTTP 400: Function tools with reasoning_effort are not supported for gpt-6-sol in /v1/chat/completions."));
        assert!(!model_unusable_error("HTTP 429: Rate limit reached"));
        assert!(!model_unusable_error("HTTP 400: Image input is not supported for this model"));
        assert!(!model_unusable_error("error decoding response body"));
    }
}
