//! AI assistant tools that read files: the C64 Assembly Expert knowledge base (`kb_*`) and the open
//! project's folder (`fs_*`). Both are read-only and stay inside their root.

use serde_json::{json, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::AppHandle;

use crate::{read_config, resolve_resource_file};

const INDEX_FILE: &str = "index-template.md";
const MAX_FILE: u64 = 2 * 1024 * 1024;

struct Doc {
    rel: String,
    name: String,
    text: String,
    lower: String,
}

static KB: Mutex<Option<(PathBuf, Arc<Vec<Doc>>)>> = Mutex::new(None);

/// Drops the loaded knowledge base (its path changed in the settings).
pub(crate) fn forget() {
    if let Ok(mut kb) = KB.lock() {
        *kb = None;
    }
}

/// The knowledge base folder: the settings' path, the bundled `knowledge/`, in a debug build also
/// the C64AssemblyExpert checkout next to the VA repository.
fn kb_root(app: &AppHandle) -> Option<PathBuf> {
    let has_index = |p: &Path| p.join(INDEX_FILE).is_file();
    let custom = read_config(app)["ai"]["knowledgePath"].as_str().unwrap_or("").trim().to_string();
    if !custom.is_empty() {
        let p = PathBuf::from(&custom);
        for c in [p.clone(), p.join("knowledge")] {
            if has_index(&c) {
                return Some(c);
            }
        }
    }
    if let Ok(p) = resolve_resource_file(app, "knowledge") {
        if has_index(&p) {
            return Some(p);
        }
    }
    #[cfg(debug_assertions)]
    {
        if let Some(root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent().and_then(Path::parent) {
            let p = root.join("C64AssemblyExpert").join("knowledge");
            if has_index(&p) {
                return Some(p);
            }
        }
    }
    None
}

fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || ["__pycache__", "node_modules", "target", "pdfs-raw"].contains(&name)
}

fn kb_wanted(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    (lower.ends_with(".md") || lower.ends_with(".txt")) && !["page_ids.txt", "failed_pages.txt"].contains(&lower.as_str())
}

fn walk(dir: &Path, root: &Path, depth: usize, out: &mut Vec<PathBuf>, keep: &dyn Fn(&str) -> bool, limit: usize) {
    if depth > 8 || out.len() >= limit {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        let path = e.path();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            if !skip_dir(&name) {
                walk(&path, root, depth + 1, out, keep, limit);
            }
        } else if ft.is_file() && keep(&name) {
            out.push(path);
            if out.len() >= limit {
                return;
            }
        }
    }
}

fn rel_of(path: &Path, root: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

fn kb_docs(app: &AppHandle) -> Option<(PathBuf, Arc<Vec<Doc>>)> {
    let root = kb_root(app)?;
    if let Ok(kb) = KB.lock() {
        if let Some((r, docs)) = kb.as_ref() {
            if *r == root {
                return Some((r.clone(), docs.clone()));
            }
        }
    }
    let mut files = Vec::new();
    walk(&root, &root, 0, &mut files, &kb_wanted, 5000);
    let docs: Vec<Doc> = files
        .into_iter()
        .filter(|p| fs::metadata(p).map(|m| m.len() <= MAX_FILE).unwrap_or(false))
        .filter_map(|p| {
            let text = String::from_utf8_lossy(&fs::read(&p).ok()?).into_owned();
            let rel = rel_of(&p, &root);
            Some(Doc { name: rel.to_lowercase().replace(['_', '-'], " "), lower: text.to_lowercase(), rel, text })
        })
        .collect();
    let docs = Arc::new(docs);
    if let Ok(mut kb) = KB.lock() {
        *kb = Some((root.clone(), docs.clone()));
    }
    Some((root, docs))
}

fn terms_of(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for t in query.to_lowercase().split(|c: char| !(c.is_alphanumeric() || c == '$' || c == '#')) {
        if t.chars().count() >= 2 && !terms.iter().any(|x| x == t) {
            terms.push(t.to_string());
        }
    }
    terms.truncate(12);
    terms
}

/// Ranked matches: the path / title words weigh most, then how many of the terms the text has, then
/// how often (capped). Each hit carries the best matching lines.
pub(crate) fn search_docs(docs: &[(String, &str, &str, &str)], query: &str, limit: usize) -> Vec<Value> {
    let terms = terms_of(query);
    if terms.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<(f64, usize)> = Vec::new();
    for (i, (_, name, _, lower)) in docs.iter().enumerate() {
        let mut present = 0usize;
        let mut freq = 0f64;
        let mut in_name = 0usize;
        for t in &terms {
            let n = lower.matches(t.as_str()).take(30).count();
            if n > 0 {
                present += 1;
                freq += (1.0 + n as f64).ln();
            }
            if name.contains(t.as_str()) {
                in_name += 1;
            }
        }
        if present == 0 && in_name == 0 {
            continue;
        }
        let score = in_name as f64 * 6.0 + (present * present) as f64 * 2.0 + freq;
        hits.push((score, i));
    }
    hits.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    hits.truncate(limit);
    hits.into_iter()
        .map(|(score, i)| {
            let (rel, _, text, _) = &docs[i];
            let lines: Vec<&str> = text.lines().collect();
            let mut best = (0usize, 0usize);
            for (n, l) in lines.iter().enumerate() {
                let ll = l.to_lowercase();
                let k = terms.iter().filter(|t| ll.contains(t.as_str())).count();
                if k > best.1 {
                    best = (n, k);
                }
            }
            let from = best.0.saturating_sub(2);
            let to = (best.0 + 7).min(lines.len());
            let mut snippet = lines[from..to].join("\n");
            if snippet.chars().count() > 700 {
                snippet = snippet.chars().take(700).collect::<String>() + "…";
            }
            let title = lines.iter().find(|l| !l.trim().is_empty()).map(|l| l.trim().trim_start_matches('#').trim()).unwrap_or("");
            json!({ "path": rel, "score": (score * 10.0).round() / 10.0, "line": best.0 + 1, "title": title.chars().take(120).collect::<String>(), "snippet": snippet })
        })
        .collect()
}

/// A path given by the model, resolved inside `root` (relative only, no `..`), must exist.
pub(crate) fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().replace('\\', "/");
    let rel = rel.trim_start_matches("./");
    let rel = rel.strip_prefix("knowledge/").unwrap_or(rel);
    let p = Path::new(rel);
    if p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_) | Component::RootDir)) {
        return Err(format!("path outside the folder: {rel}"));
    }
    let full = root.join(p);
    let canon_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let canon = fs::canonicalize(&full).map_err(|_| format!("no such file: {rel}"))?;
    if !canon.starts_with(&canon_root) {
        return Err(format!("path outside the folder: {rel}"));
    }
    Ok(canon)
}

/// Lines [from, from + count) of a text with line numbers, plus where it is in the file.
pub(crate) fn numbered(text: &str, from: usize, count: usize) -> Value {
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();
    let start = from.max(1).min(total.max(1));
    let end = (start - 1 + count).min(total);
    let width = end.to_string().len();
    let body: Vec<String> = (start - 1..end).map(|i| format!("{:>width$}| {}", i + 1, lines[i])).collect();
    json!({ "from": start, "to": end, "total": total, "text": body.join("\n") })
}

#[tauri::command]
pub async fn ai_kb_status(app: AppHandle) -> Value {
    match kb_docs(&app) {
        Some((root, docs)) => json!({ "available": true, "root": root.to_string_lossy(), "files": docs.len() }),
        None => json!({ "available": false }),
    }
}

#[tauri::command]
pub async fn ai_kb_index(app: AppHandle) -> Result<String, String> {
    let root = kb_root(&app).ok_or("knowledge base not found")?;
    fs::read_to_string(root.join(INDEX_FILE)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_kb_search(app: AppHandle, query: String, limit: Option<usize>) -> Result<Vec<Value>, String> {
    let (_, docs) = kb_docs(&app).ok_or("knowledge base not found")?;
    let view: Vec<(String, &str, &str, &str)> = docs.iter().map(|d| (d.rel.clone(), d.name.as_str(), d.text.as_str(), d.lower.as_str())).collect();
    Ok(search_docs(&view, &query, limit.unwrap_or(8).clamp(1, 25)))
}

#[tauri::command]
pub async fn ai_kb_read(app: AppHandle, path: String, from: Option<usize>, lines: Option<usize>) -> Result<Value, String> {
    let root = kb_root(&app).ok_or("knowledge base not found")?;
    let file = inside(&root, &path)?;
    let text = String::from_utf8_lossy(&fs::read(&file).map_err(|e| e.to_string())?).into_owned();
    let mut v = numbered(&text, from.unwrap_or(1), lines.unwrap_or(200).clamp(1, 500));
    v["path"] = json!(rel_of(&file, &fs::canonicalize(&root).unwrap_or(root)));
    Ok(v)
}

// ── the user's skills ─────────────────────────────────────────────────────────
// A skill is a folder with a SKILL.md: instructions, with `name:` and `description:` in its front
// matter. The settings hold folders (ai.skillDirs); each is a skill itself or has skills inside.

const SKILL_FILE: &str = "SKILL.md";
const SKILLS_MAX: usize = 100;

struct Skill {
    name: String,
    description: String,
    dir: PathBuf,
}

/// `name` and `description` of the front matter (also a folded `>` / `|` description).
fn skill_head(text: &str) -> (String, String) {
    let mut head = [String::new(), String::new()];
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim) != Some("---") {
        return Default::default();
    }
    let mut current: Option<usize> = None;
    for line in lines.take_while(|l| l.trim() != "---") {
        if line.starts_with([' ', '\t']) {
            if let Some(i) = current {
                head[i] = format!("{} {}", head[i], line.trim()).trim().to_string();
            }
            continue;
        }
        let (key, value) = line.split_once(':').unwrap_or((line, ""));
        current = match key.trim() {
            "name" => Some(0),
            "description" => Some(1),
            _ => None,
        };
        if let Some(i) = current {
            let v = value.trim();
            head[i] = if [">", "|", ">-", "|-"].contains(&v) { String::new() } else { v.trim_matches(['"', '\'']).to_string() };
        }
    }
    let [name, description] = head;
    (name, description)
}

fn find_skills(dir: &Path, depth: usize, out: &mut Vec<Skill>) {
    if out.len() >= SKILLS_MAX {
        return;
    }
    if let Ok(bytes) = fs::read(dir.join(SKILL_FILE)) {
        let (name, description) = skill_head(&String::from_utf8_lossy(&bytes));
        let name = if name.is_empty() { dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default() } else { name };
        // the same name twice: the first folder of the list wins
        if !name.is_empty() && !out.iter().any(|s| s.name == name) {
            out.push(Skill { name, description: description.chars().take(1000).collect(), dir: dir.to_path_buf() });
        }
        return;
    }
    if depth == 0 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut dirs: Vec<PathBuf> = rd.flatten().filter(|e| e.path().is_dir() && !skip_dir(&e.file_name().to_string_lossy())).map(|e| e.path()).collect();
    dirs.sort();
    for d in dirs {
        find_skills(&d, depth - 1, out);
    }
}

fn skills(app: &AppHandle) -> Vec<Skill> {
    let cfg = read_config(app);
    let mut out = Vec::new();
    for dir in cfg["ai"]["skillDirs"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        find_skills(Path::new(dir), 3, &mut out);
    }
    out
}

/// [{name, description, dir}]
#[tauri::command]
pub async fn ai_skills_list(app: AppHandle) -> Vec<Value> {
    skills(&app).iter().map(|s| json!({ "name": s.name, "description": s.description, "dir": s.dir.to_string_lossy() })).collect()
}

/// A skill's SKILL.md (with the list of its other files), or one of those files.
#[tauri::command]
pub async fn ai_skill_read(app: AppHandle, name: String, path: Option<String>, from: Option<usize>, lines: Option<usize>) -> Result<Value, String> {
    let skill = skills(&app).into_iter().find(|s| s.name == name).ok_or(format!("no such skill: {name}"))?;
    read_skill(&skill.dir, path.as_deref().unwrap_or("").trim(), from, lines)
}

fn read_skill(dir: &Path, path: &str, from: Option<usize>, lines: Option<usize>) -> Result<Value, String> {
    let path = if path.is_empty() { SKILL_FILE } else { path };
    let file = inside(dir, path)?;
    let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err(format!("not a readable file: {path}"));
    }
    let bytes = fs::read(&file).map_err(|e| e.to_string())?;
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return Err(format!("binary file, {} bytes", bytes.len()));
    }
    let mut v = numbered(&String::from_utf8_lossy(&bytes), from.unwrap_or(1), lines.unwrap_or(400).clamp(1, 1000));
    v["path"] = json!(path);
    if path == SKILL_FILE {
        let mut files = Vec::new();
        walk(dir, dir, 0, &mut files, &|n| n != SKILL_FILE, 200);
        v["files"] = json!(files.iter().map(|f| rel_of(f, dir)).collect::<Vec<_>>());
    }
    Ok(v)
}

// ── project folder ───────────────────────────────────────────────────────────

fn text_like(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    [
        "asm", "s", "a65", "inc", "vas", "ub", "c", "h", "md", "txt", "json", "proj", "cfg", "bat", "sh", "mk", "makefile", "ini", "sym", "lst",
    ]
    .contains(&ext)
        || lower == "makefile"
}

/// The project folder's files: [{path, size}], at most 2000.
#[tauri::command]
pub async fn ai_fs_list(root: String) -> Result<Vec<Value>, String> {
    let root = PathBuf::from(root);
    if !root.is_dir() {
        return Err("no project folder".into());
    }
    let mut files = Vec::new();
    walk(&root, &root, 0, &mut files, &|_| true, 2000);
    Ok(files
        .iter()
        .map(|p| json!({ "path": rel_of(p, &root), "size": fs::metadata(p).map(|m| m.len()).unwrap_or(0) }))
        .collect())
}

#[tauri::command]
pub async fn ai_fs_read(root: String, path: String, from: Option<usize>, lines: Option<usize>) -> Result<Value, String> {
    let root = PathBuf::from(root);
    let file = inside(&root, &path)?;
    let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err("a folder, not a file".into());
    }
    if meta.len() > MAX_FILE {
        return Err(format!("too large: {} bytes", meta.len()));
    }
    let bytes = fs::read(&file).map_err(|e| e.to_string())?;
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return Err(format!("binary file, {} bytes", bytes.len()));
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Ok(numbered(&text, from.unwrap_or(1), lines.unwrap_or(400).clamp(1, 1000)))
}

/// Case-insensitive text search in the project's source files: [{path, line, text}], at most 200.
#[tauri::command]
pub async fn ai_fs_search(root: String, query: String) -> Result<Vec<Value>, String> {
    let root = PathBuf::from(root);
    let needle = query.to_lowercase();
    if needle.trim().is_empty() {
        return Err("empty query".into());
    }
    let mut files = Vec::new();
    walk(&root, &root, 0, &mut files, &text_like, 2000);
    let mut out = Vec::new();
    for p in files {
        if fs::metadata(&p).map(|m| m.len() > MAX_FILE).unwrap_or(true) {
            continue;
        }
        let Ok(bytes) = fs::read(&p) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        for (n, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                out.push(json!({ "path": rel_of(&p, &root), "line": n + 1, "text": line.trim().chars().take(200).collect::<String>() }));
                if out.len() >= 200 {
                    return Ok(out);
                }
            }
        }
    }
    Ok(out)
}

/// A path for a file that may not exist yet: no `..` / absolute part, and the nearest existing
/// folder above it is inside the root (a link cannot lead out).
pub(crate) fn inside_new(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().replace('\\', "/");
    let rel = rel.trim_start_matches("./");
    let p = Path::new(rel);
    if rel.is_empty() || p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_) | Component::RootDir)) {
        return Err(format!("path outside the folder: {rel}"));
    }
    let canon_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let full = canon_root.join(p);
    let mut probe = full.parent().map(Path::to_path_buf);
    while let Some(dir) = probe {
        if dir.exists() {
            let canon = fs::canonicalize(&dir).map_err(|e| e.to_string())?;
            if !canon.starts_with(&canon_root) {
                return Err(format!("path outside the folder: {rel}"));
            }
            break;
        }
        probe = dir.parent().map(Path::to_path_buf);
    }
    if full.is_dir() {
        return Err("a folder, not a file".into());
    }
    Ok(full)
}

/// The written file's path in the form the frontend knows the project by: `inside_new` gives the canonical one
/// (`\\?\C:\…` on Windows, a symlink's target), which matches no open tab.
fn named(root: &str, rel: &str) -> String {
    let rel = rel.trim().replace('\\', "/");
    format!("{}/{}", root.replace('\\', "/").trim_end_matches('/'), rel.trim_start_matches("./"))
}

/// The whole text of a project file (for a diff), or null when it does not exist.
#[tauri::command]
pub async fn ai_fs_get(root: String, path: String) -> Result<Value, String> {
    let root = PathBuf::from(root);
    let file = inside_new(&root, &path)?;
    if !file.exists() {
        return Ok(json!({ "path": file.to_string_lossy(), "text": null }));
    }
    let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE {
        return Err(format!("too large: {} bytes", meta.len()));
    }
    let bytes = fs::read(&file).map_err(|e| e.to_string())?;
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return Err(format!("binary file, {} bytes", bytes.len()));
    }
    Ok(json!({ "path": file.to_string_lossy(), "text": String::from_utf8_lossy(&bytes).replace("\r\n", "\n") }))
}

/// Writes a text file of the project (the user approved the change in VA); the folders are made.
#[tauri::command]
pub async fn ai_fs_write(root: String, path: String, content: String) -> Result<String, String> {
    let file = inside_new(Path::new(&root), &path)?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(&file, content).map_err(|e| e.to_string())?;
    Ok(named(&root, &path))
}

/// The bytes of a project file (an asset), or null when it does not exist; max 1 MB.
#[tauri::command]
pub async fn ai_fs_bin_get(root: String, path: String) -> Result<Option<Vec<u8>>, String> {
    let file = inside_new(&PathBuf::from(root), &path)?;
    if !file.exists() {
        return Ok(None);
    }
    let len = fs::metadata(&file).map_err(|e| e.to_string())?.len();
    if len > 1 << 20 {
        return Err(format!("too large: {len} bytes"));
    }
    fs::read(&file).map(Some).map_err(|e| e.to_string())
}

/// Writes a binary project file (an asset the user approved); the folders are made.
#[tauri::command]
pub async fn ai_fs_bin_write(root: String, path: String, bytes: Vec<u8>) -> Result<String, String> {
    let file = inside_new(Path::new(&root), &path)?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(&file, bytes).map_err(|e| e.to_string())?;
    Ok(named(&root, &path))
}

/// Deletes one project file (not a folder, not the project file itself).
#[tauri::command]
pub async fn ai_fs_delete(root: String, path: String) -> Result<String, String> {
    let file = inside_new(&PathBuf::from(root), &path)?;
    let name = file.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if name.ends_with(".proj") || name.ends_with(".proj.user") {
        return Err("The project file cannot be deleted.".into());
    }
    if !file.is_file() {
        return Err(format!("{path} is not a file."));
    }
    fs::remove_file(&file).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_ranks_path_and_term_coverage() {
        let docs = vec![
            ("pages/sprite_multiplexer.txt".to_string(), "pages/sprite multiplexer.txt", "Sprite multiplexer\nsort the sprites by Y\nraster irq", "sprite multiplexer\nsort the sprites by y\nraster irq"),
            ("pages/sid.txt".to_string(), "pages/sid.txt", "SID player\nsprite mention", "sid player\nsprite mention"),
        ];
        let r = search_docs(&docs, "sprite multiplexer raster", 5);
        assert_eq!(r[0]["path"], "pages/sprite_multiplexer.txt");
        assert_eq!(r.len(), 2);
        assert!(search_docs(&docs, "x", 5).is_empty());
    }

    #[test]
    fn inside_refuses_escapes() {
        let dir = std::env::temp_dir().join(format!("va-ai-kb-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub/a.txt"), "x").unwrap();
        assert!(inside(&dir, "sub/a.txt").is_ok());
        assert!(inside(&dir, "knowledge/sub/a.txt").is_ok());
        assert!(inside(&dir, "../etc/passwd").is_err());
        assert!(inside(&dir, "/etc/passwd").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inside_new_allows_new_files_only_inside() {
        let dir = std::env::temp_dir().join(format!("va-ai-new-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        assert!(inside_new(&dir, "sub/new.asm").is_ok());
        assert!(inside_new(&dir, "deeper/still/new.asm").is_ok());
        assert!(inside_new(&dir, "../x.asm").is_err());
        assert!(inside_new(&dir, "/tmp/x.asm").is_err());
        assert!(inside_new(&dir, "sub").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    /// `KB_DIR=../knowledge cargo test --lib real_knowledge_base -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_knowledge_base_search() {
        let root = PathBuf::from(std::env::var("KB_DIR").expect("KB_DIR"));
        let mut files = Vec::new();
        walk(&root, &root, 0, &mut files, &kb_wanted, 5000);
        let docs: Vec<(String, String, String, String)> = files
            .iter()
            .map(|p| {
                let text = String::from_utf8_lossy(&fs::read(p).unwrap()).into_owned();
                let rel = rel_of(p, &root);
                (rel.clone(), rel.to_lowercase().replace(['_', '-'], " "), text.clone(), text.to_lowercase())
            })
            .collect();
        let view: Vec<(String, &str, &str, &str)> = docs.iter().map(|d| (d.0.clone(), d.1.as_str(), d.2.as_str(), d.3.as_str())).collect();
        let start = std::time::Instant::now();
        for q in ["sprite multiplexer", "stable raster interrupt", "$d016 smooth scroll", "sid player irq"] {
            let r = search_docs(&view, q, 3);
            println!("{q}: {:?}", r.iter().map(|h| h["path"].as_str().unwrap().to_string()).collect::<Vec<_>>());
            assert!(!r.is_empty());
        }
        println!("{} files, 4 searches in {:?}", docs.len(), start.elapsed());
    }

    #[test]
    fn skills_are_found_and_read_inside_their_folder() {
        let dir = std::env::temp_dir().join(format!("va-ai-skills-{}", std::process::id()));
        fs::create_dir_all(dir.join("pack/raster/notes")).unwrap();
        fs::create_dir_all(dir.join("plain")).unwrap();
        fs::write(dir.join("pack/raster/SKILL.md"), "---\r\nname: \"raster-bars\"\r\ndescription: >\r\n  Raster bars\r\n  my way.\r\nversion: 1\r\n---\r\nUse $D012.\r\n").unwrap();
        fs::write(dir.join("pack/raster/notes/a.md"), "note").unwrap();
        fs::write(dir.join("plain/SKILL.md"), "No front matter.").unwrap();
        fs::write(dir.join("secret.txt"), "x").unwrap();
        let mut found = Vec::new();
        find_skills(&dir, 3, &mut found);
        assert_eq!(found.iter().map(|s| (s.name.as_str(), s.description.as_str())).collect::<Vec<_>>(), [("raster-bars", "Raster bars my way."), ("plain", "")]);
        let v = read_skill(&found[0].dir, "", None, None).unwrap();
        assert!(v["text"].as_str().unwrap().contains("Use $D012."));
        assert_eq!(v["files"], json!(["notes/a.md"]));
        assert!(read_skill(&found[0].dir, "notes/a.md", None, None).is_ok());
        assert!(read_skill(&found[0].dir, "../../secret.txt", None, None).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn numbered_lines() {
        let v = numbered("a\nb\nc\nd", 2, 2);
        assert_eq!(v["text"], "2| b\n3| c");
        assert_eq!(v["total"], 4);
    }

    #[test]
    fn written_files_keep_the_projects_path() {
        let dir = std::env::temp_dir().join(format!("va-ai-write-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().into_owned();
        let want = |rel: &str| format!("{}/{rel}", root.replace('\\', "/"));
        let text = tauri::async_runtime::block_on(ai_fs_write(root.clone(), "./lib\\a.asm".into(), "rts".into()));
        assert_eq!(text.unwrap(), want("lib/a.asm"));
        assert_eq!(fs::read_to_string(dir.join("lib/a.asm")).unwrap(), "rts");
        let bin = tauri::async_runtime::block_on(ai_fs_bin_write(root.clone(), "a.bin".into(), vec![1]));
        assert_eq!(bin.unwrap(), want("a.bin"));
        fs::remove_dir_all(&dir).unwrap();
    }
}
