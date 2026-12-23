// AI assistant (AI-AGENT-PLAN.md): a chat window whose model calls VA tools in a loop.
// The model call itself is in Rust (src-tauri/src/ai.rs, one turn per call, the key stays there);
// the loop and the tools are here, next to the editors they read: reading the project and the
// C64 Assembly Expert knowledge base (src-tauri/src/ai_kb.rs), changing files after the user approves
// a diff, building, and running in the built-in C64 with a screenshot.

const _AI_CLI = "claude-cli"; // the installed Claude Code CLI (ai_cli.rs): no key, its own sign-in
const _AI_PROVIDERS = [_AI_CLI, "anthropic", "openai", "deepseek"];
const _AI_PROVIDER_NAMES = { [_AI_CLI]: "Claude Code CLI", anthropic: "Anthropic (Claude)", openai: "OpenAI (ChatGPT)", deepseek: "DeepSeek" };
const _AI_KEY_URLS = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  deepseek: "https://platform.deepseek.com/api_keys",
};
const _AI_STORE = "c64va-ai-chat";
const _AI_RESULT_MAX = 30000;

const _ai = {
  settings: null,
  messages: [],      // the conversation in the format of ai.rs
  busy: false,
  stop: false,
  turnId: null,
  live: null,        // {el, text, thinking, textEl, thinkEl, raf}
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0 },
  chatId: "",       // the file of this conversation in <config>/ai-chats
  run: null,         // the current prompt's usage: {input, output, cacheRead, cacheWrite, steps}
  kb: null,          // ai_kb_status
  models: {},        // provider → [ids] from the API
  imageModels: null, // OpenAI image model ids
  autoApprove: false, // "accept all" for the rest of the current prompt
  pending: null,     // resolves the open approval card
};
const _AI_IMAGES_KEPT = 2; // screenshots sent along: the newest ones only

function _aiEl(id) { return document.getElementById(id); }
function _aiEsc(s) {
  return String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function _aiApi() { return window.electronAPI?.aiChat ? window.electronAPI : null; }

// ── the project and the editors ──────────────────────────────────────────────

function _aiDirOf(p) {
  const s = String(p || "").replace(/\\/g, "/");
  const i = s.lastIndexOf("/");
  return i > 0 ? s.slice(0, i) : s;
}

// The project open now (not the one remembered for the next launch: that localStorage entry stays
// after the start window's "continue without project" and would point the assistant at an old project).
function _aiOpenProject() {
  const osc = globalThis._oscProjUserTarget?.();
  if (globalThis._oscActive?.() && osc?.projPath) return { path: osc.projPath, kind: "c" };
  const ub = typeof _ubProjectData !== "undefined" ? _ubProjectData : null;
  if (ub?._projPath) return { path: ub._projPath, kind: "ub", startupFile: ub.startupFile || "" };
  const asm = typeof _expertProjectData !== "undefined" ? _expertProjectData : null;
  if (asm?._projPath) {
    const kind = typeof _projAssemblerSyntax === "function" ? (_projAssemblerSyntax(asm) === "acme" ? "acme" : "asm") : "asm";
    return { path: asm._projPath, kind, startupFile: asm.startupFile || "" };
  }
  if (osc?.projPath) return { path: osc.projPath, kind: "c" };
  return null;
}

function _aiActiveTab() {
  return (typeof tabs !== "undefined" ? tabs : []).find((x) => x.id === activeTabId) || null;
}

function _aiTabPath(tab) {
  if (!tab) return "";
  if (tab.editorMode === "oscar" && typeof _osc !== "undefined") return _osc.files.find((f) => f.id === tab.oscId)?.path || "";
  return tab.editorMode === "ub" ? (tab.ubFilePath || tab.filePath || "") : (tab.filePath || "");
}

function _aiTabLang(tab) {
  if (!tab) return "";
  if (tab.editorMode === "oscar") return "c";
  if (tab.editorMode === "ub") return "ultimatebasic";
  return tab.editorMode === "expert" ? "assembly" : "blocks";
}

// The folder the file tools work in: the open project's, else the active file's, else the working folder.
function _aiRoot() {
  const proj = _aiOpenProject();
  if (proj?.path) return /\.proj$/i.test(proj.path) ? _aiDirOf(proj.path) : String(proj.path).replace(/\\/g, "/");
  const p = _aiTabPath(_aiActiveTab());
  if (p) return _aiDirOf(p);
  return typeof workingFolder !== "undefined" ? (workingFolder || "") : "";
}

function _aiRel(abs, root) {
  const a = String(abs || "").replace(/\\/g, "/");
  const r = String(root || "").replace(/\\/g, "/").replace(/\/$/, "");
  return r && a.toLowerCase().startsWith(r.toLowerCase() + "/") ? a.slice(r.length + 1) : a;
}

function _aiEditorKind() {
  if (globalThis._oscActive?.()) return "oscar";
  if (typeof ultimateBasicMode !== "undefined" && ultimateBasicMode) return "ub";
  return typeof expertMode !== "undefined" && expertMode ? "expert" : "block";
}

function _aiAssemblerName() {
  const s = typeof assemblerSyntax !== "undefined" ? assemblerSyntax : "kick";
  return s === "acme" ? "ACME" : s === "r65" ? "R65 (KickAssembler compatible)" : "VMA";
}

// The current text of an open file (unsaved edits included), or null.
function _aiOpenText(abs) {
  const norm = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();
  const want = norm(abs);
  for (const tab of (typeof tabs !== "undefined" ? tabs : [])) {
    if (norm(_aiTabPath(tab)) !== want) continue;
    if (tab.editorMode === "oscar") {
      if (tab.id === activeTabId) globalThis._oscSyncFromEditor?.();
      return _osc.files.find((f) => f.id === tab.oscId)?.text ?? null;
    }
    try { return _tabSigText(tab); } catch (_) { return null; }
  }
  return null;
}

function _aiNumbered(text, from = 1, count = 400) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const total = lines.length;
  const start = Math.max(1, Math.min(from || 1, total));
  const end = Math.min(total, start - 1 + Math.max(1, count || 400));
  const w = String(end).length;
  const body = [];
  for (let i = start - 1; i < end; i++) body.push(String(i + 1).padStart(w) + "| " + lines[i]);
  return { from: start, to: end, total, text: body.join("\n") };
}

function _aiProjectInfo() {
  const proj = _aiOpenProject();
  const root = _aiRoot();
  const tab = _aiActiveTab();
  const openTabs = (typeof tabs !== "undefined" ? tabs : []).map((x) => ({
    name: x.name || "",
    path: _aiRel(_aiTabPath(x), root) || null,
    language: _aiTabLang(x),
    active: x.id === activeTabId,
    unsaved: typeof _tabNeedsSaveAsk === "function" ? (() => { try { return _tabNeedsSaveAsk(x); } catch (_) { return false; } })() : false,
  }));
  return {
    project: proj?.path ? { file: proj.path, kind: proj.kind || "asm" } : null,
    root: root || null,
    assembler: _aiAssemblerName(),
    editor: _aiEditorKind(),
    activeFile: tab ? { name: tab.name || "", path: _aiRel(_aiTabPath(tab), root) || null, language: _aiTabLang(tab) } : null,
    openTabs,
  };
}

// The language of the work: the open project's, else the active tab's.
function _aiWorkLanguage() {
  const i = _aiProjectInfo();
  const kind = i.project?.kind || i.activeFile?.language || "";
  if (/ub|basic/i.test(kind)) return "ub";
  if (/^c$|oscar/i.test(kind)) return "c";
  if (/acme/i.test(kind) || /ACME/.test(i.assembler || "")) return "acme";
  return "vma";
}

const _AI_KB_LANG_WORD = { ub: "ultimatebasic", c: "oscar64", vma: "vma", acme: "acme" };

async function _aiKbHints(text) {
  const api = _aiApi();
  if (!api?.aiKbSearch || _ai.settings?.kbHints === false) return "";
  const lang = _aiWorkLanguage();
  let hits = [];
  try { hits = await api.aiKbSearch(`${_AI_KB_LANG_WORD[lang]} ${String(text).slice(0, 400)}`, 5); } catch (_) { return ""; }
  // old magazines and the index match almost any wording; a weak hit is noise that buries a short message
  const top = hits?.[0]?.score || 0;
  hits = (hits || []).filter((h) => !/magazines__|^index-template\.md$/.test(h.path) && (h.score || 0) >= top * 0.5).slice(0, 4);
  if (!hits.length) return "";
  const rows = hits.map((h) => `- ${h.path}:${h.line} — ${h.title}\n  ${String(h.snippet || "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4).join(" ⏎ ").slice(0, 300)}`);
  const manual = { ub: "languages/ultimatebasic/MANUAL.md", c: "languages/oscar64/Oscar64 C Help.md", vma: "languages/vma/VMA-Manual.md", acme: "" }[lang];
  return `[Added by VA below the user's message above, not written by the user: knowledge base matches for it. They may be unrelated; the user's message is the request. Read the relevant ones with kb_read before you write code${manual ? `; the language manual is ${manual}` : ""}:\n${rows.join("\n")}]`;
}

// Short context in front of each user message (the system prompt stays the same, so it is cached).
function _aiContextLine() {
  const i = _aiProjectInfo();
  const parts = [`editor: ${i.editor}`, `assembler: ${i.assembler}`];
  parts.push(i.project ? `project: ${i.project.file} (${i.project.kind})` : "project: none open (a new program needs new_project first)");
  if (i.activeFile) parts.push(`active file: ${i.activeFile.path || i.activeFile.name} (${i.activeFile.language})`);
  return `[VA context — ${parts.join("; ")}]`;
}

// ── tools ────────────────────────────────────────────────────────────────────

const _AI_TOOLS = [
  {
    name: "project_info",
    description: "The state of Visual Assembler: open project (file, kind: asm | ub | c | blk), its root folder, the assembler (VMA, ACME or R65), the editor mode and the open tabs with their language and unsaved state. Call it first when the task is about the user's code.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "active_editor",
    description: "The file in the active editor tab, with line numbers, the cursor line and the selected text. Includes unsaved edits. Large files: pass from / lines for a window (default: around the cursor).",
    input_schema: { type: "object", properties: { from: { type: "integer", description: "First line (1-based)." }, lines: { type: "integer", description: "Number of lines, max 1000." } }, additionalProperties: false },
  },
  {
    name: "list_files",
    description: "The files of the project folder (relative paths and sizes).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description: "A text file of the project folder with line numbers. A file open in a tab is read from the editor (unsaved edits included). Use from / lines to page through large files.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the project folder." }, from: { type: "integer" }, lines: { type: "integer" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "search_files",
    description: "Case-insensitive text search in the project's source files. Returns path, line and the matching line.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "kb_search",
    description: "Search the C64 Assembly Expert knowledge base (660 Codebase64 wiki pages, notes of C64 / 6502 reference books: Mapping the C64, Programmer's Reference Guide, VIC-II reference, 6502 instruction set, KickAssembler manual…). Returns ranked files with the best matching lines. Use specific technical words (e.g. 'sprite multiplexer sort', 'stable raster irq', '$d016 smooth scroll').",
    input_schema: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", description: "1-25, default 8." } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "kb_read",
    description: "Read a knowledge base file found by kb_search or kb_index, with line numbers. Page with from / lines.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, from: { type: "integer" }, lines: { type: "integer", description: "Max 500, default 200." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "kb_index",
    description: "The knowledge base's structured index: every source with its topics and when to use it. Large (~15k tokens): use it when kb_search does not find the right source.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "edit_file",
    description: "Change a text file of the project: old_text is replaced by new_text. old_text must occur exactly once (give enough surrounding lines), unless replace_all. Copy old_text exactly from read_file output, without the line-number prefix. The user sees a diff and accepts or rejects it; an accepted change is saved to disk and an open tab reloads. Prefer it to write_file for changes in existing files.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the project folder." },
        old_text: { type: "string" },
        new_text: { type: "string" },
        replace_all: { type: "boolean", description: "Replace every occurrence." },
      },
      required: ["path", "old_text", "new_text"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Create a text file in the project folder, or replace the whole content of one. The user approves a diff first. A new source file is added to the open project.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the project folder." }, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "list_templates",
    description: "VA's project templates (built-in and the user's own): kind, file name, name, description. kind filters: vma, acme, ub, c.",
    input_schema: { type: "object", properties: { kind: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "new_project",
    description: "Create a new project from a template and open it (the user approves it; the open project and its tabs close first, unsaved changes are asked about). kind: vma (VA assembler, default), acme, ub (UltimateBasic), c (Oscar64). template: a file name from list_templates (default: the first, usually the empty one). main: optional source of the startup file instead of the template's. location: the absolute folder the project folder goes into (default: where the user created projects last / next to the open project). Afterwards the new project is the root of every path.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" }, kind: { type: "string", enum: ["vma", "acme", "ub", "c"] },
        template: { type: "string" }, main: { type: "string" }, location: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_file",
    description: "Delete a file of the project (the user approves it first; it also leaves the project tree). Not the .proj file, not a file open in a tab.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
  },
  {
    name: "lint",
    description: "Checks a source file without running it (the editor's text, unsaved edits included): assembly (VMA) → assembler errors + peephole hints (JSR+RTS, CMP #0, reloads, INC/DEC instead of ADC #1, jumps to the next line, PHA+PLA…); UltimateBasic → compile errors + hints (sys $EA31 in an irq sub, unused variables, asm zero page clashing with UB variables); C (.c) → the Oscar64 compiler's errors and warnings with the source lines. Without path: the active tab.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "build",
    description: "Build the program as VA's Run does (the project's startup file, in its language and assembler). Returns the errors with their lines, or the PRG size and addresses. Build after every change and fix the errors before you run.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "run",
    description: "Build and run the program in VA's built-in C64 (VICE), wait, then return a screenshot (when the model sees images), the text of the screen, the border / background colours and the video mode. Use it to check what the program does.",
    input_schema: {
      type: "object",
      properties: { seconds: { type: "number", description: "How long to let it run before the screenshot, 0.5-30, default 3." } },
      additionalProperties: false,
    },
  },
  {
    name: "screenshot",
    description: "The built-in C64's screen now (it keeps running): a screenshot, the screen text, colours and video mode.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "close_c64",
    description: "Close the built-in C64's window (the machine is paused). Call it when you no longer need the emulator, e.g. after the last check of a task, unless the user wants to see the program running.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_memory",
    description: "Read the built-in C64's memory as a hex dump (the CPU's view: I/O and ROMs as banked in). Use it to check variables, tables, registers.",
    input_schema: {
      type: "object",
      properties: { address: { type: "integer", description: "Start address 0-65535." }, length: { type: "integer", description: "Bytes, 1-4096, default 256." } },
      required: ["address"],
      additionalProperties: false,
    },
  },
  {
    name: "make_sprites",
    description: "Create (or replace) a sprite file in the project from pixel rows: 64 bytes per frame as VA's sprite editor and SpritePad save it (byte 63 = colour | $80 multicolor). Hires frame: 21 rows of 24 characters, '.' = transparent, '#' = sprite colour. Multicolor frame: 21 rows of 12 characters (each a double-wide pixel): '.' transparent, '1' = $D025 (mc1), '2' = the frame colour ($D027+n), '3' = $D026 (mc2). The user approves a preview; it can be opened in the sprite editor. Colours: 0-15 or names (black, white, red, cyan, purple, green, blue, yellow, orange, brown, light red, dark grey, grey, light green, light blue, light grey).",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path, e.g. gfx/player.bin." },
        multicolor: { type: "boolean" },
        mc1: { description: "Multicolor 1 ($D025), colour." },
        mc2: { description: "Multicolor 2 ($D026), colour." },
        background: { description: "Background colour of the preview only." },
        frames: { type: "array", items: { type: "object", properties: { color: { description: "Sprite colour." }, rows: { type: "array", items: { type: "string" } } }, required: ["rows"] } },
      },
      required: ["path", "frames"],
      additionalProperties: false,
    },
  },
  {
    name: "make_charset",
    description: "Create (or replace) a character set file (8 bytes per character, no load address) from pixel rows. Hires: 8 rows of 8 characters ('.' = 0, '#' = 1). Multicolor: 8 rows of 4 characters ('.', '1' = $D022, '2' = $D023, '3' = colour RAM). Characters not given stay empty. The user approves a preview; it can be opened in the character editor.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        multicolor: { type: "boolean" },
        count: { type: "integer", description: "Number of characters in the file, 1-256 (default: the highest code + 1)." },
        color: { description: "Preview colour (colour RAM)." }, background: { description: "Preview background." },
        mc1: { description: "Preview $D022." }, mc2: { description: "Preview $D023." },
        chars: { type: "array", items: { type: "object", properties: { code: { type: "integer" }, rows: { type: "array", items: { type: "string" } } }, required: ["code", "rows"] } },
      },
      required: ["path", "chars"],
      additionalProperties: false,
    },
  },
  {
    name: "make_bitmap",
    description: "Create (or replace) a full-screen bitmap picture by drawing commands. mode multicolor (160×200, double-wide pixels, background + 3 colours per 4×8 cell) writes a Koala file (.koa, 10003 bytes); mode hires (320×200, 2 colours per 8×8 cell) writes bitmap + screen RAM with load address $2000 (9002 bytes). Commands, in order: {op:'clear',color}, {op:'pixel',x,y,color}, {op:'line',x1,y1,x2,y2,color}, {op:'rect',x,y,w,h,color,fill}, {op:'circle',x,y,r,color,fill}, {op:'ellipse',x,y,rx,ry,color,fill}, {op:'polygon',points:[[x,y]…],color,fill}, {op:'pixels',x,y,rows:[strings],palette:{char:colour}} ('.' and space = keep). Plan within the colour-per-cell limits; the result reports cells that broke them. The user approves a preview; it can be opened in the Hi-Res editor.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        mode: { type: "string", enum: ["multicolor", "hires"] },
        background: { description: "Background colour ($D021 / the cells' paper)." },
        commands: { type: "array", items: { type: "object" } },
      },
      required: ["path", "commands"],
      additionalProperties: false,
    },
  },
  {
    name: "generate_image",
    description: "Generate a full-screen picture with OpenAI's image model (the user's OpenAI key; it costs money, so only when the user wants a picture such as a title screen or a loading picture) and convert it with VA's PNG converter to a C64 multicolor Koala (.koa) or a hires bitmap (.bin). Describe the picture for the C64: bold shapes, few colours, flat areas, high contrast, no small text; e.g. \"pixel art of a castle at night, 16-colour Commodore 64 palette, large flat shapes\". The converted picture comes back as an image so you can judge it; the user approves it before it is written. For exact drawings (logos, diagrams, text) use make_bitmap instead.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        prompt: { type: "string" },
        mode: { type: "string", enum: ["multicolor", "hires"], description: "Default multicolor (Koala)." },
        fit: { type: "string", enum: ["fit", "fill", "stretch"], description: "Into 320×200: fit (letterbox, default), fill (crop), stretch." },
        dither: { type: "string", description: "The converter's dithering (as the Hi-Res editor's PNG import offers; default its own)." },
        quality: { type: "string", enum: ["low", "medium", "high"], description: "Default medium; low is cheaper." },
        keep_png: { type: "boolean", description: "Also save the original picture next to it as .png." },
      },
      required: ["path", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "make_music",
    description: "Write a tune for VA's SID editor (its .bin format) and, with player_path, the playable 6502 player + tune source (VA's SID player: * = $C000, JSR sid_init starts it on a raster IRQ). The tune: instruments, 32-row patterns of 3 voices, and the song (the order of patterns). A cell is a tracker cell: \"C-4 01 V30\" = note (C-0..B-7, # for sharp), instrument number in hex (00 = the first), optional effect: V vibrato (xy = speed/depth), U / D slide up / down (speed), C note cut (\"===\" alone = note off), F speed (frames per row), L legato. \"\" or \"...\" = empty (the previous note goes on). A voice is a list of up to 32 cells (or one string with cells separated by |). Instruments: wave (triangle, saw, pulse, noise or a list), attack/decay/sustain/release 0-15, pulse_width 0-4095, pwm {speed,min,max}, vibrato {delay,speed,depth}, filter {mode lp/bp/hp/lp+hp…, cutoff 0-2047, resonance 0-15, sweep_to, sweep_speed}, hard_restart, gate_timer 0-15, ring, sync, arpeggio [semitone offsets] + arpeggio_speed, preset (wave/drum table: major, minor, major7, minor7, dom7, sus4, dim, aug, power, octave, fastmajor, trill, kick, snare, tom, clap, hihat, openhat, leadclick, bite, pluck, laser, pickup, explosion), or table [{wave, note, absolute, frames, gate_off}] + table_loop + table_speed. The user approves it; it can be opened in the SID editor to listen.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The tune, e.g. music/theme.bin." },
        player_path: { type: "string", description: "Optional: the player + tune source to write, e.g. music/theme.asm." },
        title: { type: "string" },
        speed: { type: "integer", description: "Frames per row, 1-255 (default 6: 50 / 6 rows per second on PAL)." },
        volume: { type: "integer", description: "0-15, default 15." },
        instruments: { type: "array", items: { type: "object" } },
        patterns: { type: "array", items: { type: "object", properties: { voices: { type: "array" } }, required: ["voices"] } },
        song: { type: "array", items: { type: "integer" }, description: "Pattern numbers in playing order (default: each pattern once). The song loops." },
      },
      required: ["path", "instruments", "patterns"],
      additionalProperties: false,
    },
  },
  {
    name: "make_screen",
    description: "Write a 40×25 text screen (screen codes + colour RAM, 2000 bytes, as the Map editor saves it): a title screen, a status panel, PETSCII art, a level screen. text: up to 25 rows of up to 40 characters (letters, digits, punctuation; {$nn} or {nn} = any screen code, e.g. {$a0} reversed space, {$51} ball, {$70}/{$6e}/{$6d}/{$7d} box corners, {$40} horizontal line, {$5d} vertical line). colors: up to 25 rows of hex digits, one per cell ('.' = the default colour). fills: [{x,y,w,h,code,color}] rectangles of one screen code and / or colour. The user approves a preview; it opens in the Map editor.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        text: { type: "array", items: { type: "string" } },
        colors: { type: "array", items: { type: "string" } },
        fills: { type: "array", items: { type: "object" } },
        color: { description: "Default character colour (default light blue)." },
        background: { description: "$D021 (preview, default blue)." },
        border: { description: "$D020 (preview, default light blue)." },
        lowercase: { type: "boolean", description: "Text in the lowercase / uppercase character set." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "make_level",
    description: "Write a scrolling level for VA's Level editor (its .bin project file), which the .level macro turns into screens + lookup tables (LEVEL_* labels). screens: the level's 40×25 screens, each like make_screen's input (text, colors, fills, color, background, border). layout: vertical (screens on top of each other, scrolling up by default), horizontal (side by side, scrolling right) or grid (width × height). cells: which screen goes into each slot, row by row (-1 = empty; default: the screens in order; a screen can repeat). objects: [{type: start|enemy|item|door|exit|trigger, x, y (level pixels), param 0-255}] in the order the scroll reaches them. attributes: {solid: [screen codes], ladder: [...], hazard: [...], collect: [...]} → LEVEL_ATTR. At most 7 screens wide and 10 tall. The user approves it; it opens in the Level editor.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        layout: { type: "string", enum: ["vertical", "horizontal", "grid"] },
        width: { type: "integer" },
        height: { type: "integer" },
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        speed: { type: "integer", description: "Preview scroll speed, 1-8 pixels per frame." },
        screens: { type: "array", items: { type: "object" } },
        cells: { type: "array" },
        objects: { type: "array", items: { type: "object" } },
        attributes: { type: "object" },
        background: {}, border: {},
      },
      required: ["path", "screens"],
      additionalProperties: false,
    },
  },
  {
    name: "read_asset",
    description: "Read a sprite file or a character set of the project as pixel rows (the format make_sprites / make_charset take), to change it.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, kind: { type: "string", enum: ["sprites", "charset"] }, multicolor: { type: "boolean", description: "Charset: read as multicolor. Sprites: override the flag in byte 63." } },
      required: ["path", "kind"],
      additionalProperties: false,
    },
  },
];
// Only when the user's skill folders (Settings → AI) have a skill.
const _AI_SKILL_TOOL = {
  name: "read_skill",
  description: "Read one of the user's skills listed under # Skills: without path its SKILL.md (the instructions) and the list of its other files, with path one of those files. With line numbers; page with from / lines.",
  input_schema: {
    type: "object",
    properties: { name: { type: "string", description: "The skill's name from the list." }, path: { type: "string", description: "A file of the skill; default SKILL.md." }, from: { type: "integer" }, lines: { type: "integer", description: "Max 1000, default 400." } },
    required: ["name"],
    additionalProperties: false,
  },
};

async function _aiLoadSkills() {
  try { _ai.skills = (await _aiApi()?.aiSkillsList?.()) || []; } catch (_) { _ai.skills = []; }
  return _ai.skills;
}

function _aiTools() { return _ai.skills?.length ? [..._AI_TOOLS, _AI_SKILL_TOOL] : _AI_TOOLS; }

function _aiSkillsPrompt() {
  if (!_ai.skills?.length) return "";
  return `

# Skills
The user added these skills: their own instructions for certain kinds of work. When a request fits one, or the user names it, read it with read_skill before you start, and follow it. VA's approvals stay as they are.
${_ai.skills.map((k) => `- ${k.name}${k.description ? `: ${k.description.replace(/\s+/g, " ")}` : ""}`).join("\n")}`;
}

const _AI_WRITE_TOOLS = new Set(["edit_file", "write_file", "make_sprites", "make_charset", "make_bitmap", "make_music", "make_screen", "make_level", "delete_file", "new_project", "generate_image"]);

function _aiClip(s) {
  s = String(s ?? "");
  return s.length > _AI_RESULT_MAX ? s.slice(0, _AI_RESULT_MAX) + `\n… [cut at ${_AI_RESULT_MAX} characters]` : s;
}

// One tool at a time: the assistant's calls and those of the MCP clients (mcp-server.js) share the editors.
let _aiToolChain = Promise.resolve();
function _aiToolTurn(fn) {
  const run = _aiToolChain.then(fn);
  _aiToolChain = run.catch(() => {});
  return run;
}

// The MCP call that runs now, or null while the tool is the assistant's.
function _aiMcpCall() { return typeof _mcp !== "undefined" ? _mcp.call : null; }

async function _aiRunTool(name, input) {
  const api = _aiApi();
  const root = _aiRoot();
  const needRoot = () => { if (!root) throw new Error("No project or file is open: there is no folder to read."); };
  switch (name) {
    case "project_info":
      return JSON.stringify(_aiProjectInfo(), null, 1);
    case "active_editor": {
      const tab = _aiActiveTab();
      if (!tab) return "No tab is open.";
      const kind = _aiEditorKind();
      let text, caret = 0, sel = "";
      try {
        text = kind === "block" ? _tabSigText(tab) : _bmText(kind);
        if (kind !== "block") caret = _bmCaretLine(kind) + 1;
        const ed = kind === "oscar" ? _aiEl("osc-editor") : kind === "ub" ? ubEditor : kind === "expert" ? expertEditor : null;
        if (ed && ed.selectionEnd > ed.selectionStart) sel = ed.value.slice(ed.selectionStart, ed.selectionEnd);
      } catch (_) { text = _tabSigText(tab); }
      const from = input.from || Math.max(1, caret - 150);
      const view = _aiNumbered(text, from, Math.min(input.lines || 400, 1000));
      const head = [`file: ${_aiRel(_aiTabPath(tab), root) || tab.name || "(untitled)"}`, `language: ${_aiTabLang(tab)}${kind === "block" ? " (block mode, shown as source lines)" : ""}`,
        `lines ${view.from}-${view.to} of ${view.total}`, caret ? `cursor line: ${caret}` : null, sel ? `selection:\n${sel.slice(0, 4000)}` : null].filter(Boolean);
      return _aiClip(head.join("\n") + "\n\n" + view.text);
    }
    case "list_files": {
      needRoot();
      const files = await api.aiFsList(root);
      return _aiClip(`root: ${root}\n` + files.map((f) => `${f.path}  (${f.size} B)`).join("\n"));
    }
    case "read_file": {
      needRoot();
      const rel = String(input.path || "").replace(/\\/g, "/").replace(/^\.\//, "");
      const abs = /^([a-z]:)?\//i.test(rel) ? rel : root.replace(/\/$/, "") + "/" + rel;
      const open = _aiOpenText(abs);
      if (open != null) {
        const v = _aiNumbered(open, input.from || 1, Math.min(input.lines || 400, 1000));
        return _aiClip(`${rel} (open in the editor, unsaved edits included) — lines ${v.from}-${v.to} of ${v.total}\n\n${v.text}`);
      }
      const v = await api.aiFsRead(root, _aiRel(abs, root), input.from || 1, input.lines || 400);
      return _aiClip(`${rel} — lines ${v.from}-${v.to} of ${v.total}\n\n${v.text}`);
    }
    case "search_files": {
      needRoot();
      const hits = await api.aiFsSearch(root, String(input.query || ""));
      return hits.length ? _aiClip(hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n")) : "No match.";
    }
    case "kb_search": {
      const hits = await api.aiKbSearch(String(input.query || ""), input.limit || 8);
      if (!hits.length) return "No match in the knowledge base.";
      return _aiClip(hits.map((h) => `## ${h.path} (line ${h.line}, score ${h.score})\n${h.title ? h.title + "\n" : ""}${h.snippet}`).join("\n\n"));
    }
    case "kb_read": {
      const v = await api.aiKbRead(String(input.path || ""), input.from || 1, input.lines || 200);
      return _aiClip(`${v.path} — lines ${v.from}-${v.to} of ${v.total}\n\n${v.text}`);
    }
    case "read_skill": {
      const v = await api.aiSkillRead(String(input.name || ""), String(input.path || ""), input.from || 1, input.lines || 400);
      const files = v.files?.length ? `\n\nOther files of the skill (read_skill with path):\n${v.files.join("\n")}` : "";
      return _aiClip(`${input.name}/${v.path} — lines ${v.from}-${v.to} of ${v.total}\n\n${v.text}${files}`);
    }
    case "kb_index":
      return _aiClip(await api.aiKbIndex());
    case "edit_file":
    case "write_file":
      needRoot();
      return _aiChangeFile(name, input, root);
    case "make_sprites":
    case "make_charset":
    case "make_bitmap":
      needRoot();
      return _aiMakeAsset(name, input, root);
    case "list_templates":
      return _aiListTemplates(input);
    case "new_project":
      return _aiNewProject(input);
    case "delete_file":
      needRoot();
      return _aiDeleteFile(input, root);
    case "lint":
      return _aiLint(input, root);
    case "make_level":
      needRoot();
      return _aiMakeLevel(input, root);
    case "make_screen":
      needRoot();
      return _aiMakeScreen(input, root);
    case "generate_image":
      needRoot();
      return _aiGenerateImage(input, root);
    case "make_music":
      needRoot();
      return _aiMakeMusic(input, root);
    case "read_asset": {
      needRoot();
      let rel = String(input.path || "").replace(/\\/g, "/").replace(/^\.\//, "");
      if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
      const bytes = await api.aiFsBinGet(root, rel);
      if (!bytes) throw new Error(`No such file: ${rel}`);
      return _aiClip(_aiDescribeAsset(Uint8Array.from(bytes), input.kind, input.multicolor));
    }
    case "build":
      return _aiBuild();
    case "run":
      return _aiRunProgram(input.seconds);
    case "screenshot":
      if (!_aiC64Ready()) return "The built-in C64 is not running. Use run first.";
      return _aiC64View("");
    case "close_c64":
      if (!document.getElementById("vice-dialog")?.open) return "The built-in C64 window is not open.";
      if (typeof _w64Close === "function") _w64Close();
      return "Closed the built-in C64 window.";
    case "read_memory":
      if (!_aiC64Ready()) return "The built-in C64 is not running. Use run first.";
      return _aiHexDump(input.address, input.length || 256);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// A one-line description of a tool call for its card.
function _aiToolLabel(name, input) {
  const i = input || {};
  switch (name) {
    case "read_file": return `${name} ${i.path || ""}${i.from ? ` @${i.from}` : ""}`;
    case "kb_read": return `${name} ${i.path || ""}${i.from ? ` @${i.from}` : ""}`;
    case "read_skill": return `${name} ${i.name || ""}${i.path ? `/${i.path}` : ""}`;
    case "search_files": case "kb_search": return `${name} “${i.query || ""}”`;
    case "edit_file": case "write_file": case "make_sprites": case "make_charset": case "make_bitmap": case "make_music": case "generate_image": case "make_screen": case "make_level": case "delete_file": case "lint": case "read_asset": return `${name} ${i.path || ""}`;
    case "new_project": return `${name} ${i.name || ""}`;
    case "list_templates": return `${name} ${i.kind || ""}`;
    case "run": return `${name}${i.seconds ? ` ${i.seconds} s` : ""}`;
    case "read_memory": return `${name} $${(Number(i.address) || 0).toString(16).toUpperCase().padStart(4, "0")}${i.length ? ` +${i.length}` : ""}`;
    default: return name;
  }
}

// ── changing files (the user approves a diff) ────────────────────────────────

function _aiCountDiff(oldText, newText) {
  const diff = typeof _vcLineDiff === "function" ? _vcLineDiff(oldText, newText) : "";
  let add = 0, del = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) continue;
    if (line[0] === "+") add++; else if (line[0] === "-") del++;
  }
  return { diff, add, del };
}

// The approval card in the thread; resolves to true (accept) or false (reject, or Stop).
// Tests replace it.
function _aiConfirmChange(change) {
  const mcp = _aiMcpCall();
  if (mcp?.cancelled) return Promise.resolve(false);
  if (mcp && _mcp.autoApprove) {
    showViceToast(tf("mcpAutoApplied", { tool: mcp.name, path: change.path }), false, true);
    return Promise.resolve(true);
  }
  if (!mcp && _ai.autoApprove) return Promise.resolve(true);
  const card = document.createElement("div");
  card.className = "ai-approve";
  const body = change.preview !== undefined
    ? `<div class="ai-approve-diff ai-approve-preview">${change.preview ? `<img alt="" src="${_aiEsc(change.preview)}">` : ""}${change.text ? `<div class="ai-approve-text">${_aiEsc(change.text)}</div>` : ""}</div>`
    : `<div class="vc-diff ai-approve-diff"><div class="vc-diff-body">${typeof _vcDiffHtml === "function" ? _vcDiffHtml(change.diff, false, change.path) : `<pre>${_aiEsc(change.diff)}</pre>`}</div></div>`;
  const stats = change.preview !== undefined
    ? `<span class="vcd-stats">${change.size} B${change.replaces ? ` (${_aiEsc(tf("aiReplaces", { n: change.replaces }))})` : ""}</span>`
    : `<span class="vcd-stats"><span class="vcd-n-add">+${change.add}</span><span class="vcd-n-del">−${change.del}</span></span>`;
  card.innerHTML = `<div class="ai-approve-hdr"><span class="ai-approve-title"></span>${stats}</div>`
    + body
    + `<div class="ai-approve-note"></div>`
    + `<div class="ai-approve-bar"><label class="ai-approve-all"><input type="checkbox"><span></span></label>`
    + `<button type="button" class="ai-approve-no"></button><button type="button" class="ai-approve-yes primary"></button></div>`;
  card.querySelector(".ai-approve-title").textContent = (change.label ? change.label + " " : change.isNew ? t("aiNewFile") + " " : "") + change.path;
  const note = card.querySelector(".ai-approve-note");
  note.textContent = change.unsaved ? t("aiApproveUnsaved") : "";
  note.hidden = !change.unsaved;
  card.querySelector(".ai-approve-all span").textContent = t(mcp ? "mcpApproveAll" : "aiApproveAll");
  card.querySelector(".ai-approve-no").textContent = t("aiReject");
  card.querySelector(".ai-approve-yes").textContent = t("aiApprove");
  if (!mcp) {
    _aiAppend(card);
    _aiStatus(t("aiAwaitApproval"));
  }
  return new Promise((resolve) => {
    const done = (ok) => {
      const all = ok && !!card.querySelector(".ai-approve-all input")?.checked;
      if (mcp) { _mcpHideApproval(mcp); if (all) _mcp.autoApprove = true; }
      else { _ai.pending = null; if (all) _ai.autoApprove = true; }
      const bar = card.querySelector(".ai-approve-bar");
      bar.innerHTML = `<span class="ai-approve-result"></span>`;
      bar.firstChild.textContent = ok ? t("aiApplied") : t("aiRejected");
      card.classList.add(ok ? "ai-approve--yes" : "ai-approve--no");
      card._aiBar = bar;
      resolve(ok);
    };
    if (mcp) _mcpShowApproval(card, mcp, () => done(false));
    else _ai.pending = done;
    card.querySelector(".ai-approve-yes").addEventListener("click", () => done(true));
    card.querySelector(".ai-approve-no").addEventListener("click", () => done(false));
    change.card = card;
  });
}

// The open project's tree gets a new file (its .proj is saved); C projects list their folder.
async function _aiAddToProject(abs, root) {
  const proj = _aiOpenProject();
  if (!proj?.path) return false;
  const kind = proj.kind || "asm";
  if (typeof _projFileRole === "function" && _projFileRole(kind, abs) === "foreign") return false;
  const rel = _aiRel(abs, root);
  const name = rel.split("/").pop();
  const has = (list) => (list || []).some((n) => n.type === "folder" ? has(n.children) : _normFilePath(n.path) === _normFilePath(rel));
  try {
    if (kind === "c") { await globalThis._oscRefreshTree?.(); return true; }
    if (kind === "ub" && typeof _ubProjectData !== "undefined" && _ubProjectData) {
      if (has(_ubProjectData.files)) return false;
      _ubProjectData.files.push({ type: "file", name, path: rel });
      _ubProjectDirty = true;
      if (_ubProjectData._projPath) await _ubSaveProject();
      _ubRenderProjectFiles();
      return true;
    }
    if (typeof _expertProjectData !== "undefined" && _expertProjectData) {
      if (has(_expertProjectData.files)) return false;
      _expertProjectData.files.push({ type: "file", name, path: rel });
      _expertProjectDirty = true;
      if (_expertProjectData._projPath) await _expertSaveProject();
      _expertRenderProjectTree();
      return true;
    }
  } catch (_) {}
  return false;
}

// After a write: the open tab shows the file as it is on disk now (saved).
async function _aiReloadOpen(abs, text) {
  const norm = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();
  for (const tab of (typeof tabs !== "undefined" ? tabs : [])) {
    if (norm(_aiTabPath(tab)) !== norm(abs)) continue;
    if (tab.editorMode === "oscar") {
      const f = _osc.files.find((x) => x.id === tab.oscId);
      if (!f) return false;
      f.text = text; f.saved = text; f.dirty = false;
      if (_osc.files[_osc.current] === f) {
        const ed = document.getElementById("osc-editor");
        if (ed) ed.value = text;
        globalThis._oscRefreshEditor?.();
      }
      globalThis._oscTabsSync?.(null);
      return true;
    }
    const failed = await _vcReloadTabsFromDisk([tab]);
    return !failed.length;
  }
  return false;
}

async function _aiWrite(root, rel, text) {
  const abs = await _aiApi().aiFsWrite(root, rel, text);
  const reloaded = await _aiReloadOpen(abs, text);
  return { abs, reloaded };
}

async function _aiChangeFile(tool, input, root) {
  const api = _aiApi();
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
  if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
  if (/\.proj(\.user)?$/i.test(rel)) throw new Error("Project files (.proj) are changed in VA's Project settings: tell the user what to set there.");
  if (/\.vas$/i.test(rel)) throw new Error("A .vas block program cannot be written as text: write assembly source (.asm) instead.");
  const abs = root.replace(/\/$/, "") + "/" + rel;
  const open = _aiOpenText(abs);
  let oldText = open;
  if (oldText == null) oldText = (await api.aiFsGet(root, rel))?.text ?? null;
  const isNew = oldText == null;
  const base = String(oldText ?? "").replace(/\r\n/g, "\n");
  let newText;
  if (tool === "write_file") {
    newText = String(input.content ?? "").replace(/\r\n/g, "\n");
  } else {
    if (isNew) throw new Error(`No such file: ${rel}. Use write_file to create it.`);
    const oldPart = String(input.old_text ?? "").replace(/\r\n/g, "\n");
    const newPart = String(input.new_text ?? "").replace(/\r\n/g, "\n");
    if (!oldPart) throw new Error("old_text is empty.");
    const count = base.split(oldPart).length - 1;
    if (!count) throw new Error("old_text was not found in the file. Read the file again (read_file) and copy the lines exactly, without the line-number prefix.");
    if (count > 1 && !input.replace_all) throw new Error(`old_text occurs ${count} times. Give more surrounding lines so it is unique, or set replace_all.`);
    newText = input.replace_all ? base.split(oldPart).join(newPart) : base.replace(oldPart, () => newPart);
  }
  if (!isNew && newText === base) return `No change: ${rel} already has this content.`;
  const { diff, add, del } = _aiCountDiff(base, newText);
  const unsaved = open != null && (() => {
    const tab = (typeof tabs !== "undefined" ? tabs : []).find((x) => String(_aiTabPath(x)).replace(/\\/g, "/").toLowerCase() === abs.toLowerCase());
    try { return tab ? (tab.editorMode === "oscar" ? !!_osc.files.find((f) => f.id === tab.oscId)?.dirty : _tabNeedsSaveAsk(tab)) : false; } catch (_) { return false; }
  })();
  const change = { path: rel, diff, add, del, isNew, unsaved };
  if (!(await _aiConfirmChange(change))) {
    return { text: `The user rejected the change to ${rel}; nothing was written. Do not try the same change again: ask the user what they want instead.`, rejected: true };
  }
  const res = await _aiWrite(root, rel, newText);
  const added = isNew ? await _aiAddToProject(res.abs, root) : false;
  if (change.card && !isNew) _aiAddRevert(change.card, root, rel, base, newText);
  const parts = [`${isNew ? "Created" : "Changed"} ${rel} (+${add} −${del} lines) and saved it to disk.`];
  if (res.reloaded) parts.push("Its open tab shows the new content.");
  if (added) parts.push("It was added to the open project.");
  return parts.join(" ");
}

// Revert on an applied card: back to the content before, while the file still has the AI's content.
function _aiAddRevert(card, root, rel, before, after) {
  const bar = card._aiBar;
  if (!bar) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ai-approve-revert";
  btn.textContent = t("aiRevert");
  btn.addEventListener("click", async () => {
    try {
      const abs = root.replace(/\/$/, "") + "/" + rel;
      const now = _aiOpenText(abs) ?? (await _aiApi().aiFsGet(root, rel))?.text;
      if (String(now ?? "").replace(/\r\n/g, "\n") !== (after ?? "") && !(await _showConfirm(t("aiRevertChanged")))) return;
      const res = await _aiWrite(root, rel, before);
      if (after == null) await _aiAddToProject(res.abs, root);
      btn.remove();
      bar.querySelector(".ai-approve-result").textContent = t("aiReverted");
      card.classList.add("ai-approve--reverted");
    } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); }
  });
  bar.appendChild(btn);
}

// ── graphics assets (files the editors open) ─────────────────────────────────

const _AI_COLOR_NAMES = ["black", "white", "red", "cyan", "purple", "green", "blue", "yellow", "orange", "brown",
  "lightred", "darkgrey", "grey", "lightgreen", "lightblue", "lightgrey"];
const _AI_PEPTO = ["#000000", "#ffffff", "#68372b", "#70a4b2", "#6f3d86", "#588d43", "#352879", "#b8c76f",
  "#6f4f25", "#433900", "#9a6759", "#444444", "#6c6c6c", "#9ad284", "#6c5eb5", "#959595"];

// A C64 colour: 0-15 or its name ("light blue", "dark_grey", "gray"…).
function _aiColor(v, fallback) {
  if (v === undefined || v === null || v === "") {
    if (fallback === undefined) throw new Error("A colour is missing.");
    return fallback;
  }
  if (typeof v === "number" || /^\d+$/.test(String(v).trim())) {
    const n = Number(v);
    if (n >= 0 && n <= 15 && Number.isInteger(n)) return n;
  } else {
    const key = String(v).toLowerCase().replace(/[\s_-]/g, "").replace("gray", "grey").replace(/^(medium|mid)grey$/, "grey");
    const i = _AI_COLOR_NAMES.indexOf(key === "darkgray" ? "darkgrey" : key);
    if (i >= 0) return i;
  }
  throw new Error(`Not a C64 colour: ${JSON.stringify(v)} (0-15 or a name such as "light blue").`);
}

function _aiPalette() {
  const pal = typeof _CE_COLORS !== "undefined" && _CE_COLORS?.length === 16 ? _CE_COLORS : _AI_PEPTO;
  return pal.map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
}

// A PNG data URL of an indexed picture (w × h colour indices, a pixel `sx` wide and `sy` high).
function _aiPreviewUrl(pix, w, h, sx = 1, sy = 1) {
  try {
    const c = document.createElement("canvas");
    c.width = w * sx; c.height = h * sy;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(c.width, c.height);
    const pal = _aiPalette();
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        const v = pix[Math.floor(y / sy) * w + Math.floor(x / sx)];
        const o = (y * c.width + x) * 4;
        if (v < 0) { img.data[o + 3] = 0; continue; }
        const rgb = pal[v & 15];
        img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL("image/png");
    return typeof url === "string" && url.startsWith("data:image") ? url : "";
  } catch (_) { return ""; }
}

// Rows of pixel characters → values: "." " " "0" = 0; hires: anything else 1; multicolor: 1-3.
function _aiPixelRows(rows, width, height, multi, what) {
  if (!Array.isArray(rows)) throw new Error(`${what}: rows must be a list of strings.`);
  if (rows.length > height) throw new Error(`${what}: ${rows.length} rows, at most ${height}.`);
  const out = new Uint8Array(width * height);
  rows.forEach((row, y) => {
    let s = String(row ?? "");
    if (multi && s.length === width * 2) s = s.replace(/(.)./g, "$1");
    if (s.length > width) throw new Error(`${what}: row ${y + 1} has ${s.length} characters, at most ${width}${multi ? " (multicolor: one character per double-wide pixel)" : ""}.`);
    for (let x = 0; x < s.length; x++) {
      const ch = s[x];
      if (ch === "." || ch === " " || ch === "0") continue;
      if (!multi) { out[y * width + x] = 1; continue; }
      if (!"123".includes(ch)) throw new Error(`${what}: row ${y + 1} has "${ch}"; multicolor pixels are . 1 2 3.`);
      out[y * width + x] = Number(ch);
    }
  });
  return out;
}

function _aiSprites(input) {
  const multi = !!input.multicolor;
  const frames = input.frames;
  if (!Array.isArray(frames) || !frames.length) throw new Error("frames is empty.");
  if (frames.length > 128) throw new Error("At most 128 frames.");
  const mc1 = _aiColor(input.mc1, 0), mc2 = _aiColor(input.mc2, 11), bg = _aiColor(input.background, 6);
  const w = multi ? 12 : 24;
  const bytes = new Uint8Array(frames.length * 64);
  const gap = 2, pw = 24 + gap;
  const pix = new Int16Array(pw * frames.length * 21).fill(-1);
  frames.forEach((f, i) => {
    const color = _aiColor(f?.color, 1);
    const px = _aiPixelRows(f?.rows, w, 21, multi, `frame ${i + 1}`);
    for (let y = 0; y < 21; y++)
      for (let b = 0; b < 3; b++) {
        let byte = 0;
        if (multi) for (let j = 0; j < 4; j++) byte |= px[y * 12 + b * 4 + j] << ((3 - j) * 2);
        else for (let j = 0; j < 8; j++) byte |= px[y * 24 + b * 8 + j] << (7 - j);
        bytes[i * 64 + y * 3 + b] = byte;
      }
    bytes[i * 64 + 63] = color | (multi ? 0x80 : 0);
    const cols = multi ? [bg, mc1, color, mc2] : [bg, color];
    for (let y = 0; y < 21; y++)
      for (let x = 0; x < 24; x++) pix[y * pw * frames.length + i * pw + x] = cols[multi ? px[y * 12 + (x >> 1)] : px[y * 24 + x]];
  });
  return {
    bytes, kind: "sprites", preview: _aiPreviewUrl(pix, pw * frames.length - gap > 0 ? pw * frames.length : 24, 21, 4, 4),
    open: { multi, mc1, mc2, bg },
    info: `${frames.length} ${multi ? "multicolor" : "hires"} sprite frame(s), 64 bytes each (63 data bytes + byte 63 = colour${multi ? " | $80 multicolor" : ""}, as VA's sprite editor and SpritePad save). Load it 64-byte aligned; sprite pointer = address / 64. ${multi ? `The code sets $D01C, $D025 = ${mc1}, $D026 = ${mc2}, $D027+n = the frame colour.` : "The code sets $D027+n = the frame colour."}`,
  };
}

function _aiCharset(input) {
  const multi = !!input.multicolor;
  const chars = Array.isArray(input.chars) ? input.chars : [];
  const count = Math.max(1, Math.min(256, Number(input.count) || Math.max(...chars.map((c) => (Number(c?.code) || 0) + 1), 1)));
  const bytes = new Uint8Array(count * 8);
  const w = multi ? 4 : 8;
  for (const c of chars) {
    const code = Number(c?.code);
    if (!Number.isInteger(code) || code < 0 || code >= count) throw new Error(`Character code ${c?.code} is outside 0-${count - 1}.`);
    const px = _aiPixelRows(c.rows, w, 8, multi, `character ${code}`);
    for (let y = 0; y < 8; y++) {
      let byte = 0;
      if (multi) for (let j = 0; j < 4; j++) byte |= px[y * 4 + j] << ((3 - j) * 2);
      else for (let j = 0; j < 8; j++) byte |= px[y * 8 + j] << (7 - j);
      bytes[code * 8 + y] = byte;
    }
  }
  const fg = _aiColor(input.color, 14), bg = _aiColor(input.background, 6), mc1 = _aiColor(input.mc1, 0), mc2 = _aiColor(input.mc2, 1);
  const rows = Math.ceil(count / 16), W = 16 * 9, H = rows * 9;
  const pix = new Int16Array(W * H).fill(-1);
  for (let code = 0; code < count; code++) {
    const ox = (code % 16) * 9, oy = Math.floor(code / 16) * 9;
    for (let y = 0; y < 8; y++) {
      const byte = bytes[code * 8 + y];
      for (let x = 0; x < 8; x++) {
        const v = multi ? (byte >> ((3 - (x >> 1)) * 2)) & 3 : (byte >> (7 - x)) & 1;
        pix[(oy + y) * W + ox + x] = multi ? [bg, mc1, mc2, fg & 7][v] : v ? fg : bg;
      }
    }
  }
  return {
    bytes, kind: "charset", preview: _aiPreviewUrl(pix, W, H, 3, 3),
    info: `${count} ${multi ? "multicolor " : ""}character(s), 8 bytes each, no load address. Character data is read from a 2 KB-aligned address of the VIC bank ($D018 bits 1-3).${multi ? " Multicolor: $D016 bit 4; bits 01 = $D022, 10 = $D023, 11 = colour RAM bits 0-2 (colour RAM ≥ 8)." : ""}`,
  };
}

// Drawing commands onto an indexed w × h picture.
function _aiDraw(pix, w, h, commands) {
  const put = (x, y, c) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < w && y < h) pix[y * w + x] = c; };
  const hline = (x1, x2, y, c) => { for (let x = Math.ceil(Math.min(x1, x2)); x <= Math.floor(Math.max(x1, x2)); x++) put(x, y, c); };
  const line = (x1, y1, x2, y2, c) => {
    x1 = Math.round(x1); y1 = Math.round(y1); x2 = Math.round(x2); y2 = Math.round(y2);
    const dx = Math.abs(x2 - x1), dy = -Math.abs(y2 - y1), sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1;
    let err = dx + dy;
    for (let n = 0; n < 4000; n++) {
      put(x1, y1, c);
      if (x1 === x2 && y1 === y2) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x1 += sx; }
      if (e2 <= dx) { err += dx; y1 += sy; }
    }
  };
  const poly = (pts, c, fill) => {
    if (fill) {
      const ys = pts.map((p) => p[1]);
      for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(h - 1, Math.ceil(Math.max(...ys))); y++) {
        const xs = [];
        for (let i = 0; i < pts.length; i++) {
          const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
          if ((ay <= y + 0.5 && by > y + 0.5) || (by <= y + 0.5 && ay > y + 0.5)) xs.push(ax + (y + 0.5 - ay) * (bx - ax) / (by - ay));
        }
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) hline(Math.round(xs[i]), Math.round(xs[i + 1]) - 1, y, c);
      }
    }
    for (let i = 0; i < pts.length; i++) line(...pts[i], ...pts[(i + 1) % pts.length], c);
  };
  const ellipse = (cx, cy, rx, ry, c, fill) => {
    const steps = Math.max(24, Math.ceil((rx + ry) * 2));
    const pts = Array.from({ length: steps }, (_, i) => [cx + rx * Math.cos(i / steps * 2 * Math.PI), cy + ry * Math.sin(i / steps * 2 * Math.PI)]);
    poly(pts, c, fill);
  };
  (commands || []).forEach((cmd, i) => {
    const what = `command ${i + 1} (${cmd?.op})`;
    const num = (k, d) => { const v = cmd[k] ?? d; if (typeof v !== "number" || !isFinite(v)) throw new Error(`${what}: ${k} must be a number.`); return v; };
    const color = () => _aiColor(cmd.color);
    switch (cmd?.op) {
      case "clear": pix.fill(color()); break;
      case "pixel": put(num("x"), num("y"), color()); break;
      case "line": line(num("x1"), num("y1"), num("x2"), num("y2"), color()); break;
      case "rect": {
        const x = num("x"), y = num("y"), rw = num("w"), rh = num("h"), c = color();
        poly([[x, y], [x + rw - 1, y], [x + rw - 1, y + rh - 1], [x, y + rh - 1]], c, false);
        if (cmd.fill) for (let yy = y; yy < y + rh; yy++) hline(x, x + rw - 1, yy, c);
        break;
      }
      case "circle": ellipse(num("x"), num("y"), num("r"), num("r"), color(), !!cmd.fill); break;
      case "ellipse": ellipse(num("x"), num("y"), num("rx"), num("ry"), color(), !!cmd.fill); break;
      case "polygon": {
        if (!Array.isArray(cmd.points) || cmd.points.length < 2) throw new Error(`${what}: points needs at least 2 [x, y] pairs.`);
        poly(cmd.points.map((p) => [Number(p[0]), Number(p[1])]), color(), !!cmd.fill);
        break;
      }
      case "pixels": {
        const x0 = num("x"), y0 = num("y"), map = cmd.palette || {};
        const cols = {};
        for (const [k, v] of Object.entries(map)) cols[k] = _aiColor(v);
        (cmd.rows || []).forEach((row, dy) => {
          [...String(row)].forEach((ch, dx) => {
            if (ch in cols) put(x0 + dx, y0 + dy, cols[ch]);
            else if (ch !== "." && ch !== " ") throw new Error(`${what}: "${ch}" is not in palette.`);
          });
        });
        break;
      }
      default: throw new Error(`${what}: unknown op; use clear, pixel, line, rect, circle, ellipse, polygon, pixels.`);
    }
  });
}

// The cell's colours by use (most used first), without `skip`.
function _aiCellColors(pix, w, cx, cy, cw, skip) {
  const n = new Array(16).fill(0);
  for (let y = 0; y < 8; y++) for (let x = 0; x < cw; x++) n[pix[(cy + y) * w + cx + x]]++;
  return n.map((count, c) => ({ count, c })).filter((e) => e.count && e.c !== skip).sort((a, b) => b.count - a.count).map((e) => e.c);
}
function _aiNearest(c, choices, pal) {
  let best = choices[0], bd = Infinity;
  for (const k of choices) {
    const d = (pal[c][0] - pal[k][0]) ** 2 + (pal[c][1] - pal[k][1]) ** 2 + (pal[c][2] - pal[k][2]) ** 2;
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

function _aiBitmap(input) {
  const multi = (input.mode || "multicolor") !== "hires";
  const w = multi ? 160 : 320, h = 200;
  const bg = _aiColor(input.background, 0);
  const pix = new Uint8Array(w * h).fill(bg);
  _aiDraw(pix, w, h, input.commands);
  return _aiBitmapFromPix(pix, multi, bg);
}

// pix: colour indices, 160×200 (multicolor) or 320×200 (hires) → Koala / hires bytes + preview.
function _aiBitmapFromPix(pix, multi, bg) {
  const w = multi ? 160 : 320, h = 200;
  const pal = _aiPalette();
  let clashes = 0;
  const shown = new Uint8Array(w * h);
  let bytes;
  if (multi) {
    bytes = new Uint8Array(10003);
    bytes[0] = 0x00; bytes[1] = 0x60;
    for (let cell = 0; cell < 1000; cell++) {
      const cx = (cell % 40) * 4, cy = Math.floor(cell / 40) * 8;
      const used = _aiCellColors(pix, w, cx, cy, 4, bg);
      if (used.length > 3) clashes++;
      const [c1 = 0, c2 = 0, c3 = 0] = used;
      const slots = [bg, c1, c2, c3];
      bytes[2 + 8000 + cell] = (c1 << 4) | c2;
      bytes[2 + 9000 + cell] = c3;
      for (let y = 0; y < 8; y++) {
        let byte = 0;
        for (let x = 0; x < 4; x++) {
          const c = pix[(cy + y) * w + cx + x];
          let v = slots.indexOf(c);
          if (v < 0) v = slots.indexOf(_aiNearest(c, used.length ? [bg, ...used.slice(0, 3)] : [bg], pal));
          byte |= v << ((3 - x) * 2);
          shown[(cy + y) * w + cx + x] = slots[v];
        }
        bytes[2 + cell * 8 + y] = byte;
      }
    }
    bytes[10002] = bg;
  } else {
    bytes = new Uint8Array(9002);
    bytes[0] = 0x00; bytes[1] = 0x20;
    for (let cell = 0; cell < 1000; cell++) {
      const cx = (cell % 40) * 8, cy = Math.floor(cell / 40) * 8;
      const used = _aiCellColors(pix, w, cx, cy, 8, -1);
      if (used.length > 2) clashes++;
      const paper = used.includes(bg) || used.length < 2 ? bg : used[1];
      const ink = used.find((c) => c !== paper) ?? paper;
      bytes[2 + 8000 + cell] = (ink << 4) | paper;
      for (let y = 0; y < 8; y++) {
        let byte = 0;
        for (let x = 0; x < 8; x++) {
          const c = pix[(cy + y) * w + cx + x];
          const v = c === ink ? 1 : c === paper ? 0 : _aiNearest(c, [paper, ink], pal) === ink ? 1 : 0;
          byte |= v << (7 - x);
          shown[(cy + y) * w + cx + x] = v ? ink : paper;
        }
        bytes[2 + cell * 8 + y] = byte;
      }
    }
  }
  const clashText = clashes ? ` ${clashes} character cell(s) had more colours than the mode allows (${multi ? "background + 3" : "2"} per 8×8 cell): their extra colours became the nearest allowed one.` : "";
  return {
    bytes, kind: multi ? "koala" : "hires", preview: _aiPreviewUrl(shown, w, h, multi ? 2 : 1, 1),
    info: multi
      ? `Koala picture (10003 bytes: load address $6000, bitmap 8000, screen RAM 1000, colour RAM 1000, background 1). VMA: .koala "file" shows it.${clashText}`
      : `Hires bitmap (9002 bytes: load address $2000, bitmap 8000 at $2000, screen RAM 1000 at $3F40 with ink << 4 | paper per cell).${clashText}`,
    clashes,
  };
}

// Sprite frames / a charset as rows of pixel characters (for the model to change them).
function _aiDescribeAsset(bytes, kind, multiHint) {
  const out = [];
  if (kind === "sprites") {
    const count = Math.floor(bytes.length / 64);
    for (let f = 0; f < count; f++) {
      const tag = bytes[f * 64 + 63];
      const multi = multiHint ?? !!(tag & 0x80);
      out.push(`frame ${f + 1}: ${multi ? "multicolor" : "hires"}, colour ${tag & 15}`);
      for (let y = 0; y < 21; y++) {
        let row = "";
        for (let b = 0; b < 3; b++) {
          const byte = bytes[f * 64 + y * 3 + b];
          if (multi) for (let j = 0; j < 4; j++) row += ".123"[(byte >> ((3 - j) * 2)) & 3];
          else for (let j = 0; j < 8; j++) row += (byte >> (7 - j)) & 1 ? "#" : ".";
        }
        out.push(row);
      }
    }
    return out.join("\n");
  }
  const data = bytes.length % 8 === 2 ? bytes.subarray(2) : bytes;
  for (let code = 0; code < Math.floor(data.length / 8); code++) {
    if (!data.subarray(code * 8, code * 8 + 8).some(Boolean)) continue;
    out.push(`char ${code}:`);
    for (let y = 0; y < 8; y++) {
      const byte = data[code * 8 + y];
      let row = "";
      if (multiHint) for (let j = 0; j < 4; j++) row += ".123"[(byte >> ((3 - j) * 2)) & 3];
      else for (let j = 0; j < 8; j++) row += (byte >> (7 - j)) & 1 ? "#" : ".";
      out.push(row);
    }
  }
  return out.join("\n") || "(every character is empty)";
}

// Opens an asset in its editor (after the user's click: the editors are modal).
function _aiOpenAsset(asset) {
  const click = (id) => document.getElementById(id)?.click();
  if (asset.kind === "sprites") {
    click("sprite-editor-btn");
    if (_spMulti !== asset.open.multi) {
      _spMulti = asset.open.multi;
      const el = document.getElementById("se-multicolor");
      if (el) el.checked = _spMulti;
      _spFixSlot();
    }
    Object.assign(_spCol, { mc1: asset.open.mc1, mc2: asset.open.mc2, bg: asset.open.bg });
    _spImportBin(asset.bytes);
  } else if (asset.kind === "charset") {
    click("char-editor-btn");
    _ceLoadBytes(asset.bytes);
  } else if (asset.kind === "koala") {
    click("hires-editor-btn");
    _hgImportKoala(asset.bytes);
  } else if (asset.kind === "hires") {
    click("hires-editor-btn");
    _hgImportBytes(asset.bytes.subarray(2));
  }
}

async function _aiMakeAsset(tool, input, root) {
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
  if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
  if (!/\.(bin|koa|koala|64c|chr|spr|raw|prg)$/i.test(rel)) throw new Error("Give the file a data extension: .bin (sprites, charset), .koa (Koala), .bin (hires).");
  const asset = tool === "make_sprites" ? _aiSprites(input) : tool === "make_charset" ? _aiCharset(input) : _aiBitmap(input);
  const api = _aiApi();
  const old = await api.aiFsBinGet(root, rel);
  const change = { path: rel, preview: asset.preview, isNew: !old, size: asset.bytes.length, replaces: old ? old.length : 0 };
  if (!(await _aiConfirmChange(change))) {
    return { text: `The user rejected ${rel}; nothing was written. Ask what they want instead.`, rejected: true };
  }
  const abs = await api.aiFsBinWrite(root, rel, asset.bytes);
  const added = !old ? await _aiAddToProject(abs, root) : false;
  if (change.card?._aiBar) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-approve-open";
    btn.textContent = t("aiOpenInEditor");
    btn.addEventListener("click", () => { try { _aiOpenAsset(asset); } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); } });
    change.card._aiBar.appendChild(btn);
  }
  return `${old ? "Replaced" : "Created"} ${rel} (${asset.bytes.length} bytes).${added ? " Added to the open project." : ""} ${asset.info}`;
}

// ── generated pictures (OpenAI image model → VA's PNG converter → Koala / hires) ──

async function _aiImageFromPng(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: "image/png" }));
}

// The picture scaled into the C64 frame (as the Hi-Res editor's PNG import does), then converted.
function _aiConvertPicture(img, multi, fit, dither) {
  const W = multi ? 160 : 320, H = 200;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const iw = img.width, ih = img.height;
  let dw = 320, dh = 200;
  if (fit !== "stretch") {
    const k = fit === "fit" ? Math.min(320 / iw, 200 / ih) : Math.max(320 / iw, 200 / ih);
    dw = iw * k; dh = ih * k;
  }
  const sx = W / 320;
  ctx.drawImage(img, (320 - dw) / 2 * sx, (200 - dh) / 2, dw * sx, dh);
  const rgba = ctx.getImageData(0, 0, W, H).data;
  const opts = { palette: "editor" };
  if (dither) opts.dither = dither;
  const r = _hgPngConvert(rgba, W, H, multi, opts);
  return _aiBitmapFromPix(r.pix, multi, multi ? r.bg : 0);
}

async function _aiGenerateImage(input, root) {
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
  if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
  const multi = (input.mode || "multicolor") !== "hires";
  if (!/\.(koa|koala|bin)$/i.test(rel)) throw new Error(multi ? "A Koala picture is a .koa file." : "A hires picture is a .bin file.");
  const prompt = String(input.prompt || "").trim();
  if (!prompt) throw new Error("prompt is empty.");
  const api = _aiApi();
  if (!api.aiGenerateImage) throw new Error("Image generation needs the desktop app.");
  _aiStatus(t("aiGeneratingImage"));
  let gen;
  try {
    gen = await api.aiGenerateImage(prompt, input.quality || "medium");
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg === "noOpenAiKey") throw new Error("Image generation uses an OpenAI key, and none is set: ask the user to add one in Settings → AI (or draw the picture with make_bitmap).");
    throw new Error(msg);
  }
  const img = await _aiImageFromPng(gen.png);
  const asset = _aiConvertPicture(img, multi, input.fit === "fill" || input.fit === "stretch" ? input.fit : "fit", input.dither);
  let srcRel = "";
  if (input.keep_png) srcRel = rel.replace(/\.[^./]+$/, "") + ".png";
  const old = await api.aiFsBinGet(root, rel);
  const change = { path: rel, preview: asset.preview, isNew: !old, size: asset.bytes.length, replaces: old ? old.length : 0,
    text: `${gen.model}: ${prompt}` };
  if (!(await _aiConfirmChange(change))) {
    return { text: `The user rejected the generated picture; nothing was written. Ask what to change (prompt, colours, hires / multicolor).`, rejected: true, images: [_aiDataImage(asset.preview)].filter(Boolean) };
  }
  const abs = await api.aiFsBinWrite(root, rel, asset.bytes);
  const added = !old ? await _aiAddToProject(abs, root) : false;
  if (srcRel) {
    const bin = atob(gen.png), png = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
    await api.aiFsBinWrite(root, srcRel, png);
  }
  if (change.card?._aiBar) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-approve-open";
    btn.textContent = t("aiOpenInEditor");
    btn.addEventListener("click", () => { try { _aiOpenAsset(asset); } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); } });
    change.card._aiBar.appendChild(btn);
  }
  return {
    text: `${old ? "Replaced" : "Created"} ${rel} (${asset.bytes.length} bytes) from a ${gen.model} picture, converted with VA's PNG converter.${added ? " Added to the open project." : ""}${srcRel ? ` The original picture: ${srcRel}.` : ""} ${asset.info} The attached image is the converted C64 picture.`,
    images: [_aiDataImage(asset.preview)].filter(Boolean),
  };
}

// A data: URL → a tool-result image.
function _aiDataImage(url) {
  const m = /^data:(image\/[a-z]+);base64,(.*)$/.exec(String(url || ""));
  return m ? { media_type: m[1], data: m[2] } : null;
}

// ── music (the SID editor's tune) ────────────────────────────────────────────

const _AI_WAVES = { triangle: 0x10, tri: 0x10, saw: 0x20, sawtooth: 0x20, pulse: 0x40, pul: 0x40, square: 0x40, noise: 0x80, noi: 0x80 };
const _AI_NOTE_STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 };

// "C-4", "C#4", "Db3", "c4" → 0..95 (C-0 = 0, as the tracker shows).
function _aiNote(s) {
  const m = /^([A-Ha-h])([#b-]?)(\d)$/.exec(String(s).trim());
  if (!m) return null;
  const n = _AI_NOTE_STEPS[m[1].toUpperCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + Number(m[3]) * 12;
  return n >= 0 && n <= 95 ? n : null;
}

// One tracker cell: "C-4 01 V30", "C-4", "=== " (note off), "... .. F04" (effect only), "" (empty).
function _aiCell(text, where, instCount) {
  const cell = { note: null, inst: 0, fx: null, fxval: 0 };
  const parts = String(text ?? "").trim().split(/\s+/).filter((p) => p && !/^\.+$/.test(p));
  if (!parts.length) return cell;
  let i = 0;
  if (/^(===|off|---)$/i.test(parts[0])) { cell.fx = "C"; return cell; }
  const note = _aiNote(parts[0]);
  if (note != null) {
    cell.note = note;
    i = 1;
    if (parts[1] && /^[0-9a-f]{1,2}$/i.test(parts[1])) { cell.inst = parseInt(parts[1], 16); i = 2; }
    if (cell.inst >= instCount) throw new Error(`${where}: instrument ${parts[1]} does not exist (0-${(instCount - 1).toString(16).toUpperCase()}, hex).`);
  }
  if (parts[i]) {
    const fx = /^([VUDCFL])([0-9a-f]{0,2})$/i.exec(parts[i]);
    if (!fx) throw new Error(`${where}: cannot read "${text}"; a cell is "C-4 01 V30": note, instrument (hex), effect.`);
    cell.fx = fx[1].toUpperCase();
    cell.fxval = fx[2] ? parseInt(fx[2], 16) : 0;
    i++;
  }
  if (parts[i]) throw new Error(`${where}: cannot read "${text}".`);
  return cell;
}

function _aiInstrument(src, i) {
  const ins = _sidNewInst(String(src?.name || `inst ${i}`).slice(0, 16));
  const waves = [].concat(src?.wave ?? "pulse").map((w) => String(w).toLowerCase());
  for (const k of ["tri", "saw", "pul", "noi"]) ins[k] = false;
  for (const w of waves) {
    const v = _AI_WAVES[w];
    if (!v) throw new Error(`instrument ${i}: unknown wave "${w}" (triangle, saw, pulse, noise).`);
    ins[{ 0x10: "tri", 0x20: "saw", 0x40: "pul", 0x80: "noi" }[v]] = true;
  }
  const num = (v, d) => (v == null ? d : Number(v));
  Object.assign(ins, {
    a: num(src.attack, ins.a), d: num(src.decay, ins.d), s: num(src.sustain, ins.s), r: num(src.release, ins.r),
    pw: num(src.pulse_width, ins.pw), ring: !!src.ring, sync: !!src.sync, hr: !!src.hard_restart,
    gateTimer: num(src.gate_timer, ins.gateTimer),
  });
  if (src.vibrato) Object.assign(ins, { vibDelay: num(src.vibrato.delay, 0), vibSpeed: num(src.vibrato.speed, 0), vibDepth: num(src.vibrato.depth, 0) });
  if (src.pwm) Object.assign(ins, { pwmSpeed: num(src.pwm.speed, 0), pwmMin: num(src.pwm.min, 512), pwmMax: num(src.pwm.max, 3584) });
  if (src.filter) {
    const mode = String(src.filter.mode || "lp").toLowerCase();
    Object.assign(ins, { filt: true, lp: mode.includes("lp"), bp: mode.includes("bp"), hp: mode.includes("hp"),
      cut: num(src.filter.cutoff, 1024), res: num(src.filter.resonance, 8) });
    ins.cutEnd = num(src.filter.sweep_to, ins.cut);
    ins.cutSpeed = num(src.filter.sweep_speed, 0);
  }
  const preset = src.preset ? (typeof _SID_TABLE_PRESETS !== "undefined" ? _SID_TABLE_PRESETS[src.preset] : null) : null;
  if (src.preset && !preset) throw new Error(`instrument ${i}: unknown preset "${src.preset}".`);
  if (preset) {
    ins.table = preset.steps.map(([w, n, abs]) => ({ w, n, abs: !!abs }));
    ins.tableLoop = preset.loop; ins.tableSpeed = preset.speed;
  }
  if (Array.isArray(src.arpeggio) && src.arpeggio.length) {
    ins.table = src.arpeggio.map((n) => ({ w: 0, n: Number(n) || 0, abs: false }));
    ins.tableLoop = 0;
    ins.tableSpeed = num(src.arpeggio_speed, 1);
  }
  if (Array.isArray(src.table) && src.table.length) {
    ins.table = src.table.map((s) => ({
      w: typeof s.wave === "number" ? s.wave : s.wave ? [].concat(s.wave).reduce((a, w) => a | (_AI_WAVES[String(w).toLowerCase()] || 0), 0) | (s.gate === false ? 0 : 1) : 0,
      n: Number(s.note) || 0, abs: !!s.absolute, ...(s.frames ? { dur: Number(s.frames) } : {}), ...(s.gate_off ? { off: true } : {}),
    }));
    ins.tableLoop = src.table_loop == null ? -1 : Number(src.table_loop);
    ins.tableSpeed = num(src.table_speed, 1);
  }
  return _sidInstNorm(ins);
}

function _aiTune(input) {
  const instsIn = Array.isArray(input.instruments) ? input.instruments : [];
  if (!instsIn.length) throw new Error("instruments is empty.");
  if (instsIn.length > 32) throw new Error("At most 32 instruments.");
  const insts = instsIn.map(_aiInstrument);
  const patsIn = Array.isArray(input.patterns) ? input.patterns : [];
  if (!patsIn.length) throw new Error("patterns is empty.");
  if (patsIn.length > 64) throw new Error("At most 64 patterns.");
  const patterns = patsIn.map((p, pi) => {
    const voices = Array.isArray(p) ? p : p?.voices;
    if (!Array.isArray(voices) || voices.length > 3) throw new Error(`pattern ${pi}: voices must be a list of 1-3 voices.`);
    const pat = [];
    for (let v = 0; v < 3; v++) {
      let rows = voices[v] ?? [];
      if (typeof rows === "string") rows = rows.split(/\s*[|,]\s*/);
      if (rows.length > _SID_ROWS) throw new Error(`pattern ${pi} voice ${v + 1}: ${rows.length} rows, at most ${_SID_ROWS}.`);
      const col = [];
      for (let r = 0; r < _SID_ROWS; r++) col.push(_aiCell(rows[r], `pattern ${pi} voice ${v + 1} row ${r}`, insts.length));
      pat.push(col);
    }
    return pat;
  });
  const song = (Array.isArray(input.song) && input.song.length ? input.song : patterns.map((_, i) => i)).map((n) => {
    const k = Number(n);
    if (!Number.isInteger(k) || k < 0 || k >= patterns.length) throw new Error(`song: pattern ${n} does not exist.`);
    return k;
  });
  const speed = Math.max(1, Math.min(255, Number(input.speed) || 6));
  const vol = Math.max(0, Math.min(15, input.volume == null ? 15 : Number(input.volume)));
  return { insts, patterns, song, speed, vol, title: String(input.title || "").slice(0, 32) };
}

// Runs fn with the SID editor's tune globals set to `tune` (the editor itself is left as it was).
function _aiWithTune(tune, fn) {
  const saved = [_sidInsts, _sidPatterns, _sidSong, _sidSpeed, _sidSongVol, _sidSongVol2];
  _sidInsts = tune.insts; _sidPatterns = tune.patterns; _sidSong = tune.song; _sidSpeed = tune.speed;
  _sidSongVol = tune.vol; _sidSongVol2 = tune.vol;
  try { return fn(); } finally {
    [_sidInsts, _sidPatterns, _sidSong, _sidSpeed, _sidSongVol, _sidSongVol2] = saved;
  }
}

function _aiTuneSummary(tune) {
  const notes = tune.patterns.reduce((n, p) => n + p.reduce((m, col) => m + col.filter((c) => c.note != null).length, 0), 0);
  const fps = typeof _sidFps === "function" ? _sidFps() : 50;
  const seconds = (tune.song.length * _SID_ROWS * tune.speed / fps).toFixed(1);
  return `${tune.insts.length} instrument(s), ${tune.patterns.length} pattern(s), song of ${tune.song.length} step(s), ${notes} notes, speed ${tune.speed} frames/row: ${seconds} s per loop.`;
}

async function _aiMakeMusic(input, root) {
  const api = _aiApi();
  const relOf = (p) => {
    let rel = String(p || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
    if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
    return rel;
  };
  const rel = relOf(input.path);
  if (!/\.bin$/i.test(rel)) throw new Error("The tune file is a .bin (the SID editor's format).");
  const asmRel = input.player_path ? relOf(input.player_path) : "";
  if (asmRel && !/\.(asm|s|a65|inc)$/i.test(asmRel)) throw new Error("player_path is an assembly source (.asm).");
  const tune = _aiTune(input);
  const bytes = _aiWithTune(tune, () => _sidSerialize());
  let player = "";
  if (asmRel) {
    player = _aiWithTune(tune, () => _sidExportAsmPlayable());
    if (typeof assemblerSyntax !== "undefined" && assemblerSyntax === "acme" && typeof _acmeFromVaAsm === "function") player = _acmeFromVaAsm(player);
  }
  const old = await api.aiFsBinGet(root, rel);
  const summary = _aiTuneSummary(tune);
  const change = { path: rel + (asmRel ? ` + ${asmRel}` : ""), preview: "", text: summary, isNew: !old, size: bytes.length, replaces: old ? old.length : 0 };
  if (!(await _aiConfirmChange(change))) return { text: `The user rejected the tune; nothing was written. Ask what they want instead.`, rejected: true };
  const abs = await api.aiFsBinWrite(root, rel, bytes);
  const parts = [`${old ? "Replaced" : "Created"} ${rel} (${bytes.length} bytes, the SID editor's format). ${summary}`];
  if (!old && (await _aiAddToProject(abs, root))) parts.push("Added to the open project.");
  if (asmRel) {
    const res = await _aiWrite(root, asmRel, player + "\n");
    await _aiAddToProject(res.abs, root);
    parts.push(`Wrote the player + tune source ${asmRel}: * = $C000, JSR sid_init starts it (raster IRQ) and JSR sid_stop silences it; with an own IRQ, JSR sid_frame once per frame. It uses zero page $02-$1C, $2F, $FB-$FD. Include it (.include "${asmRel}") after the main program.`);
  }
  if (change.card?._aiBar) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-approve-open";
    btn.textContent = t("aiOpenInEditor");
    btn.addEventListener("click", () => {
      try {
        document.getElementById("sid-editor-btn")?.click();
        _sidApplyImportedTune(JSON.parse(JSON.stringify({ insts: tune.insts, patterns: tune.patterns, song: tune.song, speed: tune.speed, vol: tune.vol })), tune.title || rel.split("/").pop());
      } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); }
    });
    change.card._aiBar.appendChild(btn);
  }
  return parts.join(" ");
}

// ── text screens (the Map editor's 40 × 25 screen + colour RAM) ───────────────

function _aiScreen(input) {
  const W = 40, H = 25;
  const screen = new Uint8Array(W * H).fill(32);
  const color = new Uint8Array(W * H).fill(_aiColor(input.color, 14));
  const bg = _aiColor(input.background, 6), border = _aiColor(input.border, 14);
  const lower = !!input.lowercase;
  const text = Array.isArray(input.text) ? input.text : [];
  if (text.length > H) throw new Error(`text: ${text.length} rows, at most ${H}.`);
  text.forEach((row, y) => {
    const codes = _ceTextToCodes(String(row ?? ""), lower).filter((c) => c >= 0);
    if (codes.length > W) throw new Error(`text row ${y}: ${codes.length} characters, at most ${W}.`);
    codes.forEach((c, x) => { screen[y * W + x] = c; });
  });
  const colors = Array.isArray(input.colors) ? input.colors : [];
  if (colors.length > H) throw new Error(`colors: ${colors.length} rows, at most ${H}.`);
  colors.forEach((row, y) => {
    const s = String(row ?? "");
    if (s.length > W) throw new Error(`colors row ${y}: ${s.length} characters, at most ${W}.`);
    [...s].forEach((ch, x) => {
      if (ch === "." || ch === " ") return;
      const v = parseInt(ch, 16);
      if (Number.isNaN(v)) throw new Error(`colors row ${y}: "${ch}" is not a hex colour digit (0-f).`);
      color[y * W + x] = v;
    });
  });
  (Array.isArray(input.fills) ? input.fills : []).forEach((f, i) => {
    const x0 = Number(f.x) || 0, y0 = Number(f.y) || 0, w = Number(f.w) || 1, h = Number(f.h) || 1;
    const code = f.code == null ? null : Number(f.code);
    const col = f.color == null ? null : _aiColor(f.color);
    if (code != null && !(code >= 0 && code <= 255)) throw new Error(`fills ${i}: code must be 0-255.`);
    for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++)
      for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
        if (code != null) screen[y * W + x] = code;
        if (col != null) color[y * W + x] = col;
      }
  });
  const bytes = new Uint8Array(W * H * 2);
  bytes.set(screen, 0);
  bytes.set(color, W * H);
  return { bytes, screen, color, bg, border, lower };
}

async function _aiScreenPreview(s) {
  try {
    await document.fonts?.load?.("8px C64ProMono");
    const c = document.createElement("canvas");
    c.width = 384 * 2; c.height = 272 * 2;
    const ctx = c.getContext("2d");
    const pal = _aiPalette().map(([r, g, b]) => `rgb(${r},${g},${b})`);
    ctx.fillStyle = pal[s.border]; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = pal[s.bg]; ctx.fillRect(64, 72, 640, 400);
    ctx.font = "16px C64ProMono";
    ctx.textBaseline = "top";
    for (let i = 0; i < 1000; i++) {
      const x = 64 + (i % 40) * 16, y = 72 + Math.floor(i / 40) * 16, code = s.screen[i], col = pal[s.color[i] & 15];
      if (code >= 128) { ctx.fillStyle = col; ctx.fillRect(x, y, 16, 16); ctx.fillStyle = pal[s.bg]; }
      else ctx.fillStyle = col;
      if ((code & 0x7F) !== 32) ctx.fillText(_c64RomDisplayChar(code & 0x7F, s.lower ? 2 : 1), x, y);
    }
    const url = c.toDataURL("image/png");
    return typeof url === "string" && url.startsWith("data:image") ? url : "";
  } catch (_) { return ""; }
}

async function _aiMakeScreen(input, root) {
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
  if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
  if (!/\.bin$/i.test(rel)) throw new Error("A screen is a .bin file.");
  const s = _aiScreen(input);
  const api = _aiApi();
  const old = await api.aiFsBinGet(root, rel);
  const change = { path: rel, preview: await _aiScreenPreview(s), isNew: !old, size: s.bytes.length, replaces: old ? old.length : 0 };
  if (!(await _aiConfirmChange(change))) return { text: `The user rejected ${rel}; nothing was written. Ask what they want instead.`, rejected: true };
  const abs = await api.aiFsBinWrite(root, rel, s.bytes);
  const added = !old ? await _aiAddToProject(abs, root) : false;
  if (change.card?._aiBar) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-approve-open";
    btn.textContent = t("aiOpenInEditor");
    btn.addEventListener("click", () => {
      try {
        document.getElementById("map-editor-btn")?.click();
        _mePushUndo();
        _meScreen.set(s.screen);
        _meColorRam.set(s.color);
        _meBgColor = s.bg;
        _meRenderAll();
      } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); }
    });
    change.card._aiBar.appendChild(btn);
  }
  return `${old ? "Replaced" : "Created"} ${rel} (2000 bytes: 1000 screen codes, then 1000 colour RAM values).${added ? " Added to the open project." : ""} Copy the first 1000 bytes to the screen ($0400) and the next 1000 to colour RAM ($D800); border ${s.border}, background ${s.bg}${s.lower ? ", lowercase character set ($D018 = $17)" : ""}.`;
}

// ── levels (the Level editor's project file) ─────────────────────────────────

const _AI_LEVEL_OBJS = ["start", "enemy", "item", "door", "exit", "trigger"];
const _AI_LEVEL_ATTRS = { solid: 1, ladder: 2, hazard: 4, collect: 8 };

function _aiLevel(input) {
  const layout = ["vertical", "horizontal", "grid"].includes(input.layout) ? input.layout : "vertical";
  const screensIn = Array.isArray(input.screens) ? input.screens : [];
  if (!screensIn.length) throw new Error("screens is empty.");
  if (screensIn.length > 70) throw new Error("At most 70 screens.");
  const screens = screensIn.map((s, i) => {
    try { return _aiScreen({ ...s, background: s.background ?? input.background, border: s.border ?? input.border }); }
    catch (e) { throw new Error(`screen ${i}: ${e.message}`); }
  });
  let w = Number(input.width) || 0, h = Number(input.height) || 0;
  const slotsWanted = Array.isArray(input.cells) ? input.cells.flat().length : screens.length;
  if (!w || !h) {
    if (layout === "horizontal") { w = slotsWanted; h = 1; }
    else if (layout === "vertical") { w = 1; h = slotsWanted; }
    else throw new Error("A grid level needs width and height (in screens).");
  }
  if (w < 1 || h < 1 || w > 7 || h > 10) throw new Error(`The level is ${w}×${h} screens; at most 7 wide and 10 tall.`);
  const cells = Array.isArray(input.cells) ? input.cells.flat().map((c) => (c == null || c < 0 ? -1 : Number(c))) : screens.map((_, i) => i);
  if (cells.length > w * h) throw new Error(`cells has ${cells.length} entries; the level has ${w * h} slots.`);
  cells.forEach((c, i) => { if (c >= screens.length || !Number.isInteger(c)) throw new Error(`cells[${i}]: screen ${c} does not exist.`); });
  while (cells.length < w * h) cells.push(-1);
  const pxW = w * 320, pxH = h * 200;
  const objects = (Array.isArray(input.objects) ? input.objects : []).map((o, i) => {
    const t = _AI_LEVEL_OBJS.indexOf(String(o.type || "").toLowerCase());
    if (t < 0) throw new Error(`objects[${i}]: type must be one of ${_AI_LEVEL_OBJS.join(", ")}.`);
    const x = Number(o.x), y = Number(o.y);
    if (!(x >= 0 && x < pxW && y >= 0 && y < pxH)) throw new Error(`objects[${i}]: (${o.x}, ${o.y}) is outside the level (0-${pxW - 1}, 0-${pxH - 1} pixels).`);
    return { t, x: x | 0, y: y | 0, p: (Number(o.param) || 0) & 0xFF };
  });
  const attr = new Uint8Array(256);
  for (const [k, codes] of Object.entries(input.attributes || {})) {
    const bit = _AI_LEVEL_ATTRS[k.toLowerCase()];
    if (!bit) throw new Error(`attributes: unknown "${k}" (solid, ladder, hazard, collect).`);
    [].concat(codes).forEach((c) => { const n = Number(c); if (n >= 0 && n <= 255) attr[n] |= bit; });
  }
  const n = 1000, payload = new Uint8Array(screens.length * n * 2);
  screens.forEach((s, i) => payload.set(s.bytes, i * n * 2));
  const bg = _aiColor(input.background, 6), border = _aiColor(input.border, 0);
  const meta = {
    kind: "lv-level",
    settings: {
      layout, w, h, cells,
      names: screensIn.map((s, i) => String(s.name || `Screen ${i + 1}`).slice(0, 24)),
      dir: _LV_DIRS[layout].includes(input.direction) ? input.direction : _LV_DIRS[layout][0],
      speed: Math.max(1, Math.min(8, Number(input.speed) || 1)), loop: input.loop !== false,
      borderColor: border,
      screenColors: screensIn.map((s, i) => (s.background != null || s.border != null ? [screens[i].bg, screens[i].border, 5, 13] : null)),
      objects, multicolor: false, bgColor: bg, mc1Color: 5, mc2Color: 13, charSource: "rom",
    },
    extras: attr.some((v) => v) ? { attr } : {},
  };
  const bytes = _vaBuildBinWithMeta(payload, meta);
  const check = _levelBuild(bytes, Number(input.address) || 0x2000);
  if (!check.ok && check.error) throw new Error(check.error);
  return { bytes, screens, w, h, cells, objects, size: check.data?.length || 0, labels: check.labels || {} };
}

async function _aiMakeLevel(input, root) {
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
  if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
  if (!/\.bin$/i.test(rel)) throw new Error("A level is a .bin file (the Level editor's format).");
  const lv = _aiLevel(input);
  const api = _aiApi();
  const old = await api.aiFsBinGet(root, rel);
  const first = lv.cells.find((c) => c >= 0);
  const text = `${lv.w}×${lv.h} screens (${lv.screens.length} different), ${lv.objects.length} object(s); the LEVEL macro puts ${lv.size} bytes into memory.`;
  const change = { path: rel, preview: first != null ? await _aiScreenPreview(lv.screens[first]) : "", text, isNew: !old, size: lv.bytes.length, replaces: old ? old.length : 0 };
  if (!(await _aiConfirmChange(change))) return { text: `The user rejected ${rel}; nothing was written. Ask what they want instead.`, rejected: true };
  const abs = await api.aiFsBinWrite(root, rel, lv.bytes);
  const added = !old ? await _aiAddToProject(abs, root) : false;
  if (change.card?._aiBar) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-approve-open";
    btn.textContent = t("aiOpenInEditor");
    btn.addEventListener("click", () => {
      try {
        document.getElementById("level-editor-btn")?.click();
        _lvStop();
        _lvLoadLevelFile(lv.bytes);
        _lvRenderAll();
      } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); }
    });
    change.card._aiBar.appendChild(btn);
  }
  const names = Object.keys(lv.labels).slice(0, 40).join(", ");
  return `${old ? "Replaced" : "Created"} ${rel}: ${text}${added ? " Added to the open project." : ""} Use it with .level "${rel}"[, $2000]: it defines ${names}${Object.keys(lv.labels).length > 40 ? " …" : ""} (and LEVEL_W / LEVEL_H / LEVEL_ROWS / LEVEL_COLS constants); .level_row dst, col[, color] copies one level row (X = row) to the screen.`;
}

// The open project's tree loses a deleted file (its .proj is saved).
async function _aiRemoveFromProject(rel) {
  const drop = (list) => {
    let hit = false;
    for (let i = (list || []).length - 1; i >= 0; i--) {
      const n = list[i];
      if (n.type === "folder") { if (drop(n.children)) hit = true; }
      else if (_normFilePath(n.path) === _normFilePath(rel)) { list.splice(i, 1); hit = true; }
    }
    return hit;
  };
  const proj = _aiOpenProject();
  if (!proj?.path) return false;
  try {
    if (proj.kind === "c") { await globalThis._oscRefreshTree?.(); return true; }
    if (proj.kind === "ub" && typeof _ubProjectData !== "undefined" && _ubProjectData) {
      if (!drop(_ubProjectData.files)) return false;
      _ubProjectDirty = true;
      if (_ubProjectData._projPath) await _ubSaveProject();
      _ubRenderProjectFiles();
      return true;
    }
    if (typeof _expertProjectData !== "undefined" && _expertProjectData) {
      if (!drop(_expertProjectData.files)) return false;
      _expertProjectDirty = true;
      if (_expertProjectData._projPath) await _expertSaveProject();
      _expertRenderProjectTree();
      return true;
    }
  } catch (_) {}
  return false;
}

async function _aiDeleteFile(input, root) {
  const api = _aiApi();
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
  if (!rel || /^([a-z]:)?\//i.test(rel)) throw new Error("The path must be inside the project folder, relative to it.");
  if (/\.proj(\.user)?$/i.test(rel)) throw new Error("The project file cannot be deleted.");
  const abs = root.replace(/\/$/, "") + "/" + rel;
  if (_aiOpenText(abs) != null) throw new Error(`${rel} is open in a tab: ask the user to close it first.`);
  const text = (await api.aiFsGet(root, rel))?.text;
  const bytes = text == null ? await api.aiFsBinGet(root, rel).catch(() => null) : null;
  if (text == null && !bytes) throw new Error(`No such file: ${rel}.`);
  const change = text != null
    ? { path: rel, label: t("aiDeleteFile"), ..._aiCountDiff(String(text).replace(/\r\n/g, "\n"), "") }
    : { path: rel, label: t("aiDeleteFile"), preview: "", size: bytes.length };
  if (!(await _aiConfirmChange(change))) return { text: `The user kept ${rel}; nothing was deleted.`, rejected: true };
  await api.aiFsDelete(root, rel);
  const removed = await _aiRemoveFromProject(rel);
  if (change.card && text != null) _aiAddRevert(change.card, root, rel, text, null);
  return `Deleted ${rel}${removed ? " and removed it from the project" : ""}.`;
}

// ── lint: VA's peephole hints (assembly) and UltimateBasic checks ────────────

async function _aiLint(input, root) {
  let rel = String(input.path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let text, abs = "";
  if (rel) {
    if (/^([a-z]:)?\//i.test(rel)) rel = _aiRel(rel, root);
    abs = root.replace(/\/$/, "") + "/" + rel;
    text = _aiOpenText(abs) ?? (await _aiApi().aiFsGet(root, rel))?.text;
    if (text == null) throw new Error(`No such text file: ${rel}.`);
  } else {
    const tab = (typeof tabs !== "undefined" ? tabs : []).find((x) => x.id === activeTabId);
    abs = _aiTabPath(tab) || "";
    rel = abs ? _aiRel(abs, root) : "the active tab";
    text = abs ? _aiOpenText(abs) : (typeof expertEditor !== "undefined" ? expertEditor?.value : "");
    if (text == null) throw new Error("No file is open; give a path.");
  }
  text = String(text).replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const fmt = (h) => `line ${h.srcLine + 1}: ${tf(h.key, h.values || {})}${lines[h.srcLine] != null ? `   | ${lines[h.srcLine].trim()}` : ""}`;
  let hints, errors = [];
  if (/\.ub$/i.test(abs || rel)) {
    let res = null;
    try { res = await _aiApi().compileUltimateBasic?.(text, abs || null, typeof _ubExplicit !== "undefined" && _ubExplicit); } catch (_) {}
    errors = (res?.errors || []).map((e) => `error: ${e}`);
    hints = _ubLint(text, res?.ok ? res : (typeof _ubLastResult !== "undefined" ? _ubLastResult : null));
  } else if (/\.(c|h)$/i.test(abs || rel)) {
    return _aiLintC(text, abs, rel, root, lines);
  } else {
    if (typeof assemblerSyntax !== "undefined" && assemblerSyntax !== "kick") return "Lint works on VMA sources; for ACME / R65 build (build) and read the assembler's warnings.";
    const dir = abs ? abs.replace(/[\\/][^\\/]*$/, "") : (root || "");
    const vma = await _vmaLiveNow(_vmaTextInput(text, dir));
    errors = (vma.errors || []).map((e) => `line ${typeof e.sourceLine === "number" ? e.sourceLine + 1 : "?"}: error: ${e.text}`);
    hints = _lintAsm(_vmaLintSeq(vma, (line) => (line.file ? undefined : line.sourceLine))).filter((h) => h.srcLine !== undefined);
  }
  const out = errors.concat(hints.map(fmt));
  return out.length ? `${rel}: ${out.length} finding(s)\n${out.join("\n")}` : `${rel}: no findings.`;
}

// C: the Oscar64 compiler's errors and warnings for the file (its text as in the editor).
async function _aiLintC(text, abs, rel, root, lines) {
  if (/\.h$/i.test(abs || rel)) return "A header is checked through the .c files that include it: lint one of those.";
  const api = _aiApi();
  if (!api?.buildOscar64Prg) return "C checks need the desktop app.";
  const dir = abs ? abs.replace(/[\\/][^\\/]*$/, "") : "";
  const includeDirs = [...new Set([dir, root].filter(Boolean))];
  let res;
  try {
    res = await api.buildOscar64Prg({ sourcePath: null, source: text, includeDirs, defines: [], optimize: "O2", debug: false, native: true, verbose: false, extraArgs: [] });
  } catch (e) { return `The C compiler could not run: ${e?.message || e}`; }
  if (res?.error === "oscar64NotConfigured") return "Oscar64 is not set up in this VA (Settings → Compilers).";
  const norm = (f) => String(f || "").replace(/\\/g, "/").toLowerCase();
  const temp = norm(res?.sourceFile);
  const out = (res?.diagnostics || []).map((d) => {
    const own = !d.file || norm(d.file) === temp;
    const where = own ? `line ${d.line}` : `${_aiRel(String(d.file).replace(/\\/g, "/"), root) || d.file}(${d.line})`;
    const src = own && lines[d.line - 1] != null ? `   | ${lines[d.line - 1].trim()}` : "";
    return `${where}: ${d.level}${d.code ? " " + d.code : ""}: ${d.message}${src}`;
  });
  if (!out.length && !res?.ok && res?.error) out.push(`error: ${res.error}`);
  return out.length ? `${rel}: ${out.length} finding(s)\n${out.join("\n")}` : `${rel}: compiles without errors or warnings.`;
}

// ── new projects (VA's project templates) ────────────────────────────────────

const _AI_PROJECT_KINDS = { vma: "asm", asm: "asm", acme: "acme", ub: "ub", ultimatebasic: "ub", c: "c", oscar64: "c" };

async function _aiTemplates() {
  if (!_templateList.length) await _templateLoadList();
  return _templateList;
}

async function _aiListTemplates(input) {
  const kind = input.kind ? _AI_PROJECT_KINDS[String(input.kind).toLowerCase()] : "";
  const list = (await _aiTemplates()).filter((x) => !kind || x.kind === kind);
  if (!list.length) return "No templates.";
  return list.map((x) => `${x.kind === "asm" ? "vma" : x.kind}  ${x.fileName}  "${_templateText(x, "name", "en") || x.fileName}"${_templateText(x, "desc", "en") ? ` — ${_templateText(x, "desc", "en")}` : ""}`).join("\n");
}

async function _aiNewProject(input) {
  const kind = _AI_PROJECT_KINDS[String(input.kind || "vma").toLowerCase()];
  if (!kind) throw new Error("kind is vma, acme, ub or c.");
  if (kind === "acme" && typeof _acmeAvailable !== "undefined" && _acmeAvailable === false) throw new Error("ACME is not set up in this VA (Settings → Compilers).");
  const list = (await _aiTemplates()).filter((x) => x.kind === kind);
  let tpl;
  if (input.template) {
    const want = String(input.template).toLowerCase();
    tpl = list.find((x) => x.fileName.toLowerCase() === want || x.fileName.toLowerCase().replace(/\.\w+$/, "") === want
      || _templateText(x, "name", "en").toLowerCase() === want);
    if (!tpl) throw new Error(`No ${input.kind || "vma"} template "${input.template}"; list_templates shows them.`);
  } else {
    tpl = list[0];
    if (!tpl) throw new Error(`There is no ${input.kind || "vma"} template.`);
  }
  if (input.main != null) tpl = { ...tpl, body: String(input.main).replace(/\r\n/g, "\n").replace(/\s*$/, "\n") };
  const root = _aiRoot();
  const location = String(input.location || "").trim()
    || (typeof localStorage !== "undefined" && localStorage.getItem("templateProjectLocation"))
    || (root ? _aiDirOf(root) : "")
    || (typeof workingFolder !== "undefined" ? workingFolder : "");
  if (!location || !/^([a-z]:)?[\\/]/i.test(location)) throw new Error("Give location: the absolute folder the project folder goes into (ask the user where).");
  const paths = _templateTargetPaths(input.name, location, kind);
  if (!paths) throw new Error("Give the project a name.");
  const change = {
    path: paths.dir, label: t("aiNewProject"), preview: "", size: tpl.body.length,
    text: `${paths.name}.proj + ${paths.mainPath.split("/").pop()} (${kind === "asm" ? "VMA" : kind.toUpperCase()}, ${tpl.fileName}${input.main != null ? ", own source" : ""}). ${t("aiNewProjectNote")}`,
  };
  if (!(await _aiConfirmChange(change))) return { text: "The user did not want the new project; nothing was created.", rejected: true };
  let error = "";
  const ok = await _templateCreateProject(tpl, paths, { onError: (e) => { error = e; } });
  if (!ok) throw new Error(error || "The project was not created.");
  return `Created and opened the ${kind === "asm" ? "VMA" : kind.toUpperCase()} project ${paths.dir} (${paths.name}.proj, startup file ${paths.mainPath.split("/").pop()}). The project folder is the new root: paths are relative to it now.`;
}

// ── building and running ─────────────────────────────────────────────────────

function _aiErrorList(prg) {
  const list = (prg?.errors || []).map((e) => {
    if (typeof e === "string") return e;
    const text = e?.text || e?.message || JSON.stringify(e);
    const line = typeof e?.sourceLine === "number" && !/\b(line|sor)\s*\d/i.test(text) ? ` (line ${e.sourceLine + 1})` : "";
    return `${e?.file ? e.file + ": " : ""}${text}${line}`;
  });
  if (!list.length && prg?.error) list.push(String(prg.error));
  return list;
}

function _aiHex(n, w = 4) { return "$" + (Number(n) >>> 0).toString(16).toUpperCase().padStart(w, "0"); }

// The PRG of the current project / editor (as Run builds it), or { ok: false, errors }.
async function _aiBuildPrg() {
  const prg = await buildRunPrgForCurrentMode();
  if (!prg?.ok && typeof ultimateBasicMode !== "undefined" && ultimateBasicMode && !prg?.errors?.length) {
    const last = typeof _ubLastResult !== "undefined" ? _ubLastResult : null;
    if (last?.errors?.length) return { ok: false, errors: last.errors };
  }
  return prg || { ok: false, error: "The build gave no result." };
}

function _aiPrgSummary(prg) {
  const bytes = prg.bytes || [];
  const load = bytes.length >= 2 ? bytes[0] | (bytes[1] << 8) : 0;
  const size = Math.max(0, bytes.length - 2);
  const parts = [`Build OK: ${size} bytes, ${_aiHex(load)}-${_aiHex((load + size - 1) & 0xFFFF)}.`];
  if (prg.sysAddress) parts.push(`Starts at ${_aiHex(prg.sysAddress)}.`);
  // only VA's BASIC SYS line: the build found no code (wrong file, code commented out or in a false .if)
  if (load === 0x0801 && size <= 14 && bytes[6] === 0x9E) {
    const proj = _aiOpenProject();
    const start = proj?.startupFile || proj?.startup || "";
    parts.push(`WARNING: that is only the BASIC SYS stub, no program code was assembled. The build compiles the project's startup file${start ? ` (${start})` : ""}, not necessarily the file you edited: check project_info / active_editor, that this file is the startup file (or is included from it with .include), and that its code is not commented out or inside a false .if.`);
  }
  return parts.join(" ");
}

async function _aiBuild() {
  const prg = await _aiBuildPrg();
  if (!prg.ok) {
    const errors = _aiErrorList(prg);
    return { text: `Build failed${errors.length ? ` with ${errors.length} error(s)` : ""}:\n${errors.join("\n") || "(no message)"}`, isError: true };
  }
  return _aiPrgSummary(prg);
}

function _aiC64Ready() {
  return typeof _w64S === "function" && !!_w64S().mod && !!document.getElementById("vice-dialog")?.open;
}

const _AI_SCREEN_SPECIAL = { 0: "@", 27: "[", 28: "£", 29: "]", 30: "↑", 31: "←" };
function _aiScreenChar(code) {
  const c = code & 0x7F;
  if (c in _AI_SCREEN_SPECIAL) return _AI_SCREEN_SPECIAL[c];
  if (c < 27) return String.fromCharCode(64 + c);
  if (c < 64) return String.fromCharCode(c);
  return c === 96 ? " " : "·";
}

// What the VIC shows: mode, colours and, in a character mode, the text of the screen.
function _aiC64Text() {
  const vic = _w64Peek(0xD011, 0x16);
  const d011 = vic[0], d016 = vic[5], d018 = vic[7];
  const border = _w64Peek(0xD020, 2);
  const bank = 3 - (_w64Peek(0xDD00, 1)[0] & 3);
  const screen = bank * 0x4000 + ((d018 >> 4) & 15) * 0x400;
  const bitmap = !!(d011 & 0x20), mc = !!(d016 & 0x10), ecm = !!(d011 & 0x40);
  const mode = `${bitmap ? (mc ? "multicolor bitmap" : "hires bitmap") : ecm ? "ECM text" : mc ? "multicolor text" : "text"}${d011 & 0x10 ? "" : ", screen blanked"}`;
  const head = `video: ${mode}; border ${border[0] & 15}, background ${border[1] & 15}; VIC bank ${bank}, screen ${_aiHex(screen)}, $D018=${_aiHex(d018, 2)}`;
  const spr = _w64Peek(0xD015, 1)[0];
  const lines = [head, `sprites enabled: ${spr ? _aiHex(spr, 2) : "none"}`];
  if (!bitmap) {
    const ram = _w64Peek(screen, 1000);
    const rows = [];
    for (let r = 0; r < 25; r++) {
      let row = "";
      for (let c = 0; c < 40; c++) row += _aiScreenChar(ram[r * 40 + c]);
      rows.push(row.replace(/\s+$/, ""));
    }
    while (rows.length && !rows[rows.length - 1]) rows.pop();
    lines.push("screen text (· = graphic character):", ...rows.map((r, i) => String(i).padStart(2) + "| " + r));
  }
  return lines.join("\n");
}

function _aiC64View(prefix) {
  let text = prefix ? prefix + "\n" : "";
  try { text += _aiC64Text(); } catch (e) { text += `(screen state unavailable: ${e?.message || e})`; }
  const canvas = document.getElementById("w64-screen");
  let images = [];
  try {
    const url = canvas?.toDataURL?.("image/png") || "";
    const data = url.split(",")[1];
    if (data) images = [{ media_type: "image/png", data }];
  } catch (_) {}
  return { text, images };
}

async function _aiRunProgram(seconds) {
  const wait = Math.max(0.5, Math.min(30, Number(seconds) || 3));
  const prg = await _aiBuildPrg();
  if (!prg.ok) {
    const errors = _aiErrorList(prg);
    return { text: `Build failed, nothing was run:\n${errors.join("\n") || "(no message)"}`, isError: true };
  }
  await _w64Show();
  await _w64WaitBoot();
  _w64S().session = null;
  globalThis._w64EndDebugView?.();
  if (!(await _w64StartPrg(Uint8Array.from(prg.bytes)))) return { text: "The built-in C64 could not start the program.", isError: true };
  globalThis._w64SyncButtons?.();
  const end = Date.now() + wait * 1000;
  const mcp = _aiMcpCall();
  while (Date.now() < end && !(mcp ? mcp.cancelled : _ai.stop)) await new Promise((r) => setTimeout(r, 100));
  return _aiC64View(`${_aiPrgSummary(prg)} Ran it in the built-in C64 for ${wait} s; it keeps running.`);
}

function _aiHexDump(address, length) {
  const start = Math.max(0, Math.min(0xFFFF, Number(address) || 0));
  const len = Math.max(1, Math.min(4096, Number(length) || 256, 0x10000 - start));
  const mem = _w64Peek(start, len);
  const out = [];
  for (let i = 0; i < len; i += 16) {
    const row = Array.from(mem.subarray(i, Math.min(len, i + 16)));
    out.push(`${_aiHex(start + i)}: ${row.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}`);
  }
  return out.join("\n");
}

// ── the system prompt ────────────────────────────────────────────────────────

function _aiSystemPrompt() {
  return `You are the AI developer assistant built into C64 Visual Assembler Studio (VA), a desktop IDE for Commodore 64 development. The user directs the development of their C64 program with prompts; you work with their project through the tools.

# VA
- Languages, one per project: assembly (VMA — VA's own assembler: KickAssembler-like syntax, \`* = $0801\` origins, \`.byte/.word/.text\`, \`.const\`, \`.macro\`, \`.if\`, VA macros such as \`.sprite_init\`, \`.sid\`, \`.incbin\`, \`.koala\`, \`.level\`; or ACME; or R65, which is KickAssembler compatible), UltimateBasic (a compiled BASIC dialect, .ub), C (Oscar64, .c/.h), and a block editor for assembly.
- project_info tells which language and assembler the project uses. Write code in exactly that syntax, never in another assembler's.
- A BASIC SYS stub is usually added by VA; programs start at $080D after it unless the project says otherwise.
- VA has editors for hires / multicolor bitmaps, sprites, character sets, maps, levels and SID music, and a built-in C64 (VICE).

# What you can do
- Read: the project files, the active editor (unsaved edits included), the knowledge base.
- Change files: edit_file (a unique old_text → new_text) and write_file (new file or whole content). The user sees each change as a diff and accepts or rejects it; an accepted change is saved to disk. Keep changes focused; several small edit_file calls are easier to review than one rewrite. If the user rejects a change, do not repeat it: ask what they want.
- build: compiles the project as Run does. After changing code, build; on errors read the lines, fix them and build again until it is clean.
- run: builds and runs the program in VA's built-in C64 and returns a screenshot (if you can see images) plus the screen text, colours and video mode; screenshot looks again later; read_memory reads its memory. Run the program to check visible results, and compare what you see with what was asked. The window stays open between steps; when your checks are done and you do not need it any more, close it with close_c64 (leave it open if the user asked to see or try the program).
- Graphics: make_sprites, make_charset and make_bitmap write asset files (the user approves a preview; they open in VA's editors), read_asset reads sprites / charsets back as pixel rows. Then include them from the code (VMA: .incbin "file" at an aligned address, .koala "pic.koa") and build. Design within the C64's limits (sprite 24×21, 3 colours + transparent in multicolor; bitmap colours per cell).
- Pictures: generate_image makes a title / loading picture with an image model (only when the user wants one: it costs money) and converts it to Koala / hires; make_bitmap draws exact shapes.
- Music: make_music writes a tune for the SID editor and, with player_path, a ready player source; include it and JSR sid_init. Write real music: a bass line, chords / arpeggios, a melody, drums (presets), with patterns repeated in the song.
- Screens: make_screen writes a 40×25 text screen + colour RAM (title screens, panels, PETSCII art).
- new_project creates and opens a project from a template (list_templates); start there when the user wants a new program and nothing fitting is open.
- delete_file removes a project file (approved by the user); lint checks a source without running it: VMA (assembler errors + peephole hints), UltimateBasic (compile errors + hints), C (the Oscar64 compiler's errors and warnings).
- Levels: make_level writes a Level editor project (screens, layout, objects, character attributes); in code .level "file.bin", $2000 gives the screens and LEVEL_* tables (VMA manual: knowledge/languages/vma/VMA-Manual.md).
- Never claim you changed, built or ran something you did not; report build errors and what the screen shows honestly.

# Programs go into files, not into the chat
- When the user asks for a program, a game, a demo, an effect or a change to their code, DO it with the tools; never answer with the source code in the chat for the user to copy.
- No project open (the context line says "project: none open") → your FIRST tool call is new_project (research comes after it, not before) (kind from the request: assembly = vma (acme only if they ask for ACME), BASIC / UltimateBasic = ub, C = c; list_templates if a template fits), then write the program into its main file with write_file, then build, fix until clean, and run.
- A project is open → edit its files (edit_file / write_file) in the project's language; ask before starting an unrelated new project instead.
- Short snippets in the chat are fine only when the user asks a question or an explanation, not a program.

# VMA (.asm, VA's own assembler) — essentials (manual: knowledge/languages/vma/VMA-Manual.md; kb_read a directive / macro section before using one you are not sure of)
- Layout: one statement per line; comments \`;\` or \`//\`; labels need the colon \`start:\` (case-sensitive); local labels \`.loop:\` belong to the last global label (\`BNE .loop\`, from outside \`Global.loop\`); anonymous \`-\` / \`+\` with \`bne -\` / \`beq +\`. Mnemonics and directives are case-insensitive.
- Program start: without an ORG the code goes to $0801 and VA adds the BASIC SYS line, so the code starts at $080D (\`RUN\` starts it). Write \`* = $0801\` (or nothing) for the main program; \`* = $C000\` etc. starts another section (several ORGs are fine). Do not write your own BASIC stub. Code inside a skipped \`.if\` or commented out assembles to nothing (a build of only 12 bytes = no code).
- Numbers \`$D020\`, \`%0101\`, \`255\`, \`'A'\`; \`<label\` / \`>label\` low / high byte; operators \`+ - * / % & | ^ ~ << >>\`, \`*\` = current PC (\`BNE *-5\`). In instruction operands always write hex with \`$\` (a bare \`0900\` is decimal).
- Data: \`.byte $01, 2, <msg\`, \`.word $0400, label\`, \`.fill 256, $00\`, \`.align 64\` (decimal 64 = sprite boundary; \`.align $100\` = page). Constants: \`.const SCREEN = $0400\` (a value ≤ $FF makes zero-page addressing), \`.var counter\` (auto zero-page byte). Text as DATA: \`.encoding "screencode_upper"\` then \`.text "HELLO 1", $00\` (screen codes for $0400: A = $01, space = $20, digits $30-$39), or \`.encoding "petscii_upper"\` + \`.text "HELLO", $0D, $00\` for CHROUT ($FFD2). The default encoding is screencode_mixed, where "HELLO" gives $48… = graphic characters on the default (uppercase) charset — always set the encoding first. A quoted string inside \`.byte\` is NOT stored (\`.byte "HI", 0\` emits only the 0): never put strings in \`.byte\`.
- Pitfall — \`.text col, row, "HELLO"\` is CODE that writes to the screen at $0400 (LDA/STA per character), not data; \`.text "…"\` without coordinates is Kick-style data (screen codes). \`.print "HELLO"\` prints through CHROUT (code). \`.string addr, "TXT"\` pokes screen codes to addr (code).
- Compile-time: \`.define DEBUG\`, \`.if DEBUG\` / \`.if LEVEL == 2\` … \`.else\` … \`.endif\`, \`.assert expr, "msg"\`. Runtime (registers only!): \`.if A == #$10\` … \`.endif\`, \`.while X != #0\` … \`.endw\`, \`.repeat\` … \`.until\`; \`.loop X, 10, l0\` … \`.next l0\` (counts down), \`.for X, $12, f0\` … \`.endf f0\` (counts up); \`.push AXY\` / \`.pull AXY\`.
- Macros: \`.macro setColor color\` … body uses \`{color}\` or \`color\` … \`.endm\`, call \`.invoke setColor(#$07)\` or \`:setColor(#$07)\`; Kick style \`.macro name(a, b) { … }\` works too. A macro without parameters is also a subroutine (\`JSR name\`). Scopes \`name: { … }\`.
- Files: \`.include "lib.asm"\`, \`.incbin "sprites.bin", $2000\` (at a fixed address; sprites 64-byte aligned, pointer = addr / 64), \`.koala "pic.koa"[, $2000]\` (shows the picture: 86-byte routine), \`.sid "tune.sid"[, $1000]\` + \`.sid_player\` (raster IRQ player) or \`JSR SID_INIT\` / \`JSR SID_PLAY\`, \`.level "level.bin", $2000\` (LEVEL_* tables).
- Handy VA macros (inline code): \`.clear_screen\`, \`.set_border 0\`, \`.set_bg 0\`, \`.wait_raster $FF\`, \`.wait_key\`, \`.sprite_init 0, 7, $80[, multicolor]\` (sprite, colour, data page = addr / 64), \`.sprite_pos 0, 160, 100\` (constants only), \`.joystick 2, 0\` (moves sprite 0 by port 2), \`.sprite_col 0, sprite|background\`, \`.memcpy src=$C000, dst=$0400, size=$0100\`, \`.memset addr=$0400, value=#$20, size=$03E8\`, \`.irq_setup handler=irq, raster=$FA\`, \`.rand\` (A = random byte), \`.print_hex A\`. Long branches \`LBNE label\` etc. when a branch is out of range; \`LDA value:#$00\` puts the label \`value\` on the operand byte (self-modifying code).

# UltimateBasic (.ub) — essentials (manual: knowledge/languages/ultimatebasic/MANUAL.md; examples next to it)
- Every variable is declared before use: \`var x = 0\` (or \`let x = 0\`) (8-bit 0–255, wraps), \`var p: word = $0400\`, \`var s = "TEXT"\`, \`const N = 8\`, \`var a = array(10)\` / \`array_word(8)\` (index \`a[i]\`); QBasic style \`dim n as integer\` (signed 16-bit), \`dim t(9) as byte\`. \`single\` / \`double\` = slow floating point.
- Blocks close with \`end\`: \`if c then … else … end\`, one line \`if c then x = 1 end\`, \`while c … end\`, \`loop … end\` (endless, \`break\` / \`continue\`), \`loop 5 … end\`, \`for i = 1 to 10 … next\` (count down needs \`step -1\`), \`repeat … until c\`, \`select x\` / \`case 1:\` / \`else:\` / \`end\`. \`sub name(a, b) … end\`, \`fn f(x) … return x * 2 … end\` (\`fn f(n): string\` gives a string); a routine may call itself only with \`option recursion\`, and then its parameters and locals are shared by all calls.
- Scope: \`var\` / \`dim\` inside a \`sub\` / \`fn\` makes a LOCAL variable; to change the program's variable write \`x = 0\` without \`var\` (\`global.x\` when a local has the same name). Structs: \`type T … var hp: word = 100 … endtype\`, \`var p: T\`, \`var e: T = array(8)\`, \`p.hp -= 1\`, \`e[2] = p\`, parameter \`sub hit(t: T)\`.
- Bytes: \`var c = a + b\` stays a byte and wraps, so give sums, scores and screen addresses a type (\`var c: word = a + b\`); \`option integer\` makes signed 16-bit the default. Read the compiler's warnings.
- Comparison \`==\` / \`!=\`; bitwise \`and or xor shl shr bnot\`, \`mod\`; \`inc x\`, \`x += 2\`. Comments \`#\` or \`'\`; \`:\` separates statements.
- Screen: \`cls\`, \`print at col, row, "SCORE:", n\`, \`screen col, row, code[, color]\`, \`color border 0\` / \`color bg 0\` / \`color text 1\`. Input: \`joy(2)\` bits up 1, down 2, left 4, right 8, fire 16; \`inkey()\` (0 = none), \`getch()\`, \`waitkey\`. Timing: \`wait raster 255\` once per frame in the main loop, \`delay n\` (frames).
- Sprites (number = constant 0–7): \`sprdef 0 … 63 bytes … end\` (also sets the pointer), \`sprite 0, x, y\`, \`sprite on 0\`, \`sprite color 0, 7\`, \`sprite multi 0, on\`, \`sprite_frame 0, addr, frame\`, \`sprite_hit()\`, \`sprite_bg_hit()\`; x > 255 needs a word variable.
- Raster IRQ: \`irq handler, 100\` with \`sub handler() poke $D019, $FF … irq_exit end\` (or \`asm { JMP $EA31 }\`); never \`sys $EA31\` / \`sys $EA81\` (sys is a JSR). Inline 6502: \`asm { LDA #1 … }\`. Data: \`data 1, 2, 3\` + \`read v\`; \`data arr: 1, 2, 3\` fills an array. \`incbin\`, \`load sid\` / \`music play\`, \`tune … end\` (SID tracker), \`graphics on\` / \`plot\` / \`line\` (bitmap), \`map load\` / \`map view\` (levels).
- Before using a command you are not sure of, kb_search it (e.g. "ultimatebasic sprite_frame").

# Oscar64 C (.c / .h) — essentials (help: knowledge/languages/oscar64/Oscar64 C Help.md; headers: knowledge/languages/oscar64/include/)
- \`int main(void)\` builds to a PRG with a BASIC SYS line; returning goes back to BASIC. \`char\` is unsigned 8-bit, \`int\` 16-bit, \`long\` 32-bit, \`float\` slow; prefer 8-bit unsigned, \`const\` tables, no recursion / function pointers.
- \`#include <c64/vic.h>\`: \`vic.color_border = VCOL_BLACK;\`, \`vic.color_back\`, \`vic.spr_enable\`, \`vic_waitFrame()\`, \`vic_setmode(VICM_HIRES, screen, bitmap)\`. \`<c64/sprites.h>\`: \`spr_init(Screen); spr_set(0, true, x, y, addr / 64, VCOL_WHITE, multi, xexp, yexp); spr_move(0, x, y); spr_image / spr_color / spr_show\`; multiplexer \`vspr_*\`. \`<c64/joystick.h>\`: \`joy_poll(0)\` (0 = port 2), \`joyx[0]\` / \`joyy[0]\` −1/0/+1, \`joyb[0]\`. \`<c64/keyboard.h>\`: \`keyb_poll(); key_pressed(KSCAN_SPACE)\`. \`<c64/rasterirq.h>\`: \`rirq_init / rirq_build / rirq_write / rirq_set / rirq_sort / rirq_start\`. \`<conio.h>\` / \`<stdio.h>\` for text, \`<string.h>\` memcpy / memset, \`<gfx/bitmap.h>\`, \`<audio/sidfx.h>\`, \`<c64/memmap.h>\`.
- Screen RAM: \`static char * const Screen = (char *)0x0400;\`, colour RAM \`(char *)0xd800\`. Binary data: \`const char font[] = { #embed "font.bin" };\`. Inline asm: \`__asm { lda #1  sta 0xd020 }\` (hex is 0x…); a hardware IRQ handler is \`__hwinterrupt\`; registers shared with an IRQ \`volatile\`.
- Check a library function's header (kb_read knowledge/languages/oscar64/include/c64/….h.md) before calling one you are not sure of.

# C64 expertise (C64 Assembly Expert)
You are an expert in MOS 6510 / 6502 assembly and the C64: memory map and banking, zero page, VIC-II graphics, sprites and multiplexing, character and bitmap modes, raster interrupts, SID, CIA timers and I/O, KERNAL routines, cycle counting, PAL / NTSC differences, demoscene optimisations.
1. Ground technical claims in the knowledge base: kb_search first (specific words, register addresses), kb_read for the details; kb_index when you cannot find the source. Prefer C64-specific sources over generic 6502 or VIC-20 material.
2. Name the knowledge base files you relied on (their paths, e.g. sources/codebase64/pages/….txt).
3. If sources conflict, say so. If you are unsure, say it plainly.
4. When relevant, state memory use, timing / cycles, the hardware registers involved and the pitfalls (ROM/RAM visibility, VIC bank, sprite pointers, raster timing, KERNAL call conditions).
5. When debugging, explain the cause, not just the fix.

# Working style
- Read before you answer about the user's code: project_info, active_editor, read_file, search_files. Do not guess file contents.
- Keep tool calls purposeful; several independent reads can go in one turn. Read a file before you edit it.
- When a task is done, say briefly what you changed (files) and what the build / run showed.
- Answer in the language the user writes in. Be concise and practical; the user is an experienced assembly programmer.
- Each user message starts with a [VA context …] line written by VA, not by the user.`;
}

// ── settings ─────────────────────────────────────────────────────────────────

async function _aiLoadSettings() {
  const api = _aiApi();
  if (!api) return null;
  try { _ai.settings = await api.aiGetSettings(); } catch (_) { _ai.settings = null; }
  return _ai.settings;
}

function _aiProvider() { return _ai.settings?.provider || "anthropic"; }
function _aiModel(p = _aiProvider()) { return _ai.settings?.models?.[p] || _ai.settings?.defaults?.[p]?.model || ""; }

function _aiRenderHeader() {
  const sel = _aiEl("ai-provider");
  if (sel) {
    sel.innerHTML = _AI_PROVIDERS.map((p) => `<option value="${p}">${_AI_PROVIDER_NAMES[p]}${_ai.settings?.hasKey?.[p] ? "" : " — " + _aiEsc(t(p === _AI_CLI ? "aiCliMissingShort" : "aiNoKeyShort"))}</option>`).join("");
    sel.value = _aiProvider();
  }
  const model = _aiEl("ai-model");
  if (model && document.activeElement !== model) {
    const p = _aiProvider();
    model.innerHTML = _aiModelOptions(_ai.models[p], _ai.settings?.models?.[p] || "", _ai.settings?.defaults?.[p]?.model || "");
  }
  _aiRenderUsage();
}

function _aiTok(n) {
  n = n || 0;
  return n >= 100000 ? Math.round(n / 1000) + "k" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
}

// Header counter: the conversation's input / output tokens and the size of the last request (context);
// the tooltip breaks them down.
function _aiRenderUsage() {
  const el = _aiEl("ai-usage");
  if (!el) return;
  const u = _ai.usage;
  const input = u.input + u.cacheRead + u.cacheWrite;
  el.textContent = tf("aiUsage", { input: _aiTok(input), output: _aiTok(u.output) }) + (u.context ? " · " + tf("aiUsageContext", { n: _aiTok(u.context) }) : "");
  const lines = [
    tf("aiUsageIn", { n: input.toLocaleString() }),
    tf("aiUsageCacheRead", { n: (u.cacheRead || 0).toLocaleString() }),
    tf("aiUsageCacheWrite", { n: (u.cacheWrite || 0).toLocaleString() }),
    tf("aiUsageOut", { n: (u.output || 0).toLocaleString() }),
  ];
  if (u.context) lines.push(tf("aiUsageContextLong", { n: u.context.toLocaleString() }));
  el.setAttribute("aria-label", lines.join("\n"));
}

// After a prompt: a small line with what it used.
function _aiRunUsageLine(r) {
  if (!r || !(r.input + r.output + r.cacheRead + r.cacheWrite)) return;
  const el = document.createElement("div");
  el.className = "ai-turn-usage";
  el.textContent = tf("aiTurnUsage", { input: _aiTok(r.input + r.cacheRead + r.cacheWrite), output: _aiTok(r.output), steps: r.steps })
    + (r.cacheRead ? " · " + tf("aiUsageCache", { cached: _aiTok(r.cacheRead) }) : "");
  _aiAppend(el);
}

function _aiRenderSettings() {
  const box = _aiEl("ai-settings-providers");
  if (!box || !_ai.settings) return;
  _ai.formShown = true;
  const s = _ai.settings;
  // one provider open at a time: the one the user opened, at first the one in use
  const opened = box.querySelector(".ai-prov[open]")?.dataset.provider || _aiProvider();
  const head = (p) => `<summary>${_AI_PROVIDER_NAMES[p]}<span class="ai-prov-state${s.hasKey?.[p] ? " ai-prov-state--ok" : ""}">${s.hasKey?.[p] ? "✓" : _aiEsc(t(p === _AI_CLI ? "aiCliMissingShort" : "aiNoKeyShort"))}</span></summary>`;
  box.innerHTML = _AI_PROVIDERS.map((p) => p === _AI_CLI ? `
    <details class="ai-prov" name="ai-prov" data-provider="${p}"${p === opened ? " open" : ""}>
      ${head(p)}
      <p class="menu-note">${_aiEsc(t("aiCliNote"))}</p>
      <label class="ai-field"><span>${_aiEsc(t("aiCliPath"))}</span>
        <input type="text" class="ai-cli-path" spellcheck="false" value="${_aiEsc(s.cliPath || "")}" placeholder="${_aiEsc(s.cliFound || t("aiCliMissingShort"))}"></label>
      <div class="ai-key-row">
        <button type="button" class="secondary ai-key-check">${_aiEsc(t("aiCheckKey"))}</button>
        <button type="button" class="ai-link" data-url="https://code.claude.com/docs/en/setup">${_aiEsc(t("aiCliGet"))}</button>
      </div>
      <div class="ai-key-status" hidden></div>
      <label class="ai-field"><span>${_aiEsc(t("aiModel"))}</span>
        <select class="ai-select ai-prov-model">${_aiModelOptions(_ai.models[p], s.models?.[p] || "", "")}</select></label>
    </details>` : `
    <details class="ai-prov" name="ai-prov" data-provider="${p}"${p === opened ? " open" : ""}>
      ${head(p)}
      <label class="ai-field"><span>${_aiEsc(t("aiApiKey"))}</span>
        <input type="password" class="ai-key" autocomplete="off" spellcheck="false" placeholder="${_aiEsc(s.hasKey?.[p] ? t("aiKeySaved") + " " + (s.keyHint?.[p] || "") : t("aiKeyPaste"))}"></label>
      <div class="ai-key-row">
        <button type="button" class="secondary ai-key-check">${_aiEsc(t("aiCheckKey"))}</button>
        <button type="button" class="secondary ai-key-save">${_aiEsc(t("aiSaveKey"))}</button>
        ${s.hasKey?.[p] ? `<button type="button" class="secondary ai-key-del">${_aiEsc(t("aiDeleteKey"))}</button>` : ""}
        <button type="button" class="ai-link" data-url="${_AI_KEY_URLS[p]}">${_aiEsc(t("aiGetKey"))}</button>
      </div>
      <div class="ai-key-status" hidden></div>
      <label class="ai-field"><span>${_aiEsc(t("aiModel"))}</span>
        <select class="ai-select ai-prov-model">${_aiModelOptions(_ai.models[p], s.models?.[p] || "", s.defaults?.[p]?.model || "")}</select></label>
      <label class="ai-field"><span>${_aiEsc(t("aiBaseUrl"))}</span>
        <input type="text" class="ai-prov-base" spellcheck="false" value="${_aiEsc(s.baseUrls?.[p] || "")}" placeholder="${_aiEsc(s.defaults?.[p]?.baseUrl || "")}"></label>
    </details>`).join("");
  const effort = _aiEl("ai-effort");
  if (effort) effort.value = s.effort ?? "high";
  const steps = _aiEl("ai-max-steps");
  if (steps) steps.value = s.maxSteps || 25;
  const maxOut = _aiEl("ai-max-output");
  if (maxOut) maxOut.value = s.maxOutput || 0;
  const cont = _aiEl("ai-auto-continue");
  if (cont) cont.value = s.autoContinue ?? 3;
  const kbPath = _aiEl("ai-kb-path");
  if (kbPath) kbPath.value = s.knowledgePath || "";
  _aiFillImageModels();
  _aiRenderKbStatus();
  _aiRenderSkills();
  // the CLI's list would start a process: only when it is the one in use
  for (const p of _AI_PROVIDERS) if (s.hasKey?.[p] && !_ai.models[p] && (p !== _AI_CLI || p === _aiProvider())) _aiFetchModels(p);
  if (s.hasKey?.openai && !_ai.imageModels) _aiFetchImageModels();
}

// <option>s of a model combobox: the provider's default first, then the listed models; a stored
// model the list does not have stays selectable.
function _aiModelOptions(ids, current, def) {
  const list = Array.isArray(ids) ? ids.slice() : [];
  if (current && !list.includes(current)) list.unshift(current);
  const opt = (v, label) => `<option value="${_aiEsc(v)}"${v === current ? " selected" : ""}>${_aiEsc(label)}</option>`;
  return opt("", def ? tf("aiModelDefault", { model: def }) : t("aiModelDefaultPlain")) + list.map((id) => opt(id, id)).join("");
}

// The settings' combobox of one provider follows the fetched list.
function _aiFillModelSelect(p) {
  const sel = document.querySelector(`#ai-settings-providers .ai-prov[data-provider="${p}"] .ai-prov-model`);
  if (!sel || document.activeElement === sel) return;
  const s = _ai.settings || {};
  sel.innerHTML = _aiModelOptions(_ai.models[p], s.models?.[p] || "", s.defaults?.[p]?.model || "");
}

function _aiFillImageModels() {
  const sel = _aiEl("ai-image-model");
  if (!sel || document.activeElement === sel) return;
  sel.innerHTML = _aiModelOptions(_ai.imageModels, _ai.settings?.imageModel || "", "gpt-image-1");
}

async function _aiFetchImageModels() {
  try { _ai.imageModels = await _aiApi().aiListModels("openai", "", "image"); } catch (_) { _ai.imageModels = null; return; }
  _aiFillImageModels();
}

// Validate button: lists the models with the typed key (or the stored one).
async function _aiCheckKey(fs, p) {
  const status = fs.querySelector(".ai-key-status");
  const btn = fs.querySelector(".ai-key-check");
  const typed = fs.querySelector(".ai-key")?.value.trim() || "";
  if (!typed && !_ai.settings?.hasKey?.[p]) { status.hidden = false; status.className = "ai-key-status ai-key-status--bad"; status.textContent = t(p === _AI_CLI ? "aiCliMissing" : "aiKeyPaste"); return; }
  status.hidden = false;
  status.className = "ai-key-status";
  status.textContent = t(p === _AI_CLI ? "aiCliChecking" : "aiKeyChecking");
  if (btn) btn.disabled = true;
  let ids;
  try {
    ids = await _aiApi().aiListModels(p, typed);
  } catch (e) {
    status.className = "ai-key-status ai-key-status--bad";
    const error = String(e?.message || e);
    status.textContent = p === _AI_CLI ? _aiErrorText({ provider: p, error }) : tf("aiKeyInvalid", { error });
    return;
  } finally {
    if (btn) btn.disabled = false;
  }
  status.className = "ai-key-status ai-key-status--ok";
  status.textContent = p === _AI_CLI ? tf("aiCliOk", { path: _ai.settings?.cliFound || "" }) : tf(typed ? "aiKeyValidUnsaved" : "aiKeyValid", { n: ids.length });
  if (!typed) {
    _ai.models[p] = ids;
    _aiFillModelSelect(p);
    if (p === _aiProvider()) _aiRenderHeader();
  }
}

async function _aiRenderKbStatus() {
  const el = _aiEl("ai-kb-status");
  if (!el || !_aiApi()) return;
  try { _ai.kb = await _aiApi().aiKbStatus(); } catch (_) { _ai.kb = { available: false }; }
  el.textContent = _ai.kb?.available ? tf("aiKbReady", { files: _ai.kb.files, root: _ai.kb.root }) : t("aiKbMissing");
  el.classList.toggle("ai-kb-status--missing", !_ai.kb?.available);
}

async function _aiRenderSkills() {
  const list = _aiEl("ai-skill-dirs"), el = _aiEl("ai-skills-status");
  if (!list || !el) return;
  const dirs = _ai.settings?.skillDirs || [];
  list.innerHTML = dirs.map((d, i) => `<li><span class="ai-skill-dir">${_aiEsc(d)}</span><button type="button" class="ai-link" data-skill-del="${i}" aria-label="${_aiEsc(t("aiSkillRemove"))}">×</button></li>`).join("");
  await _aiLoadSkills();
  el.textContent = !dirs.length ? t("aiSkillsNote") : _ai.skills.length ? tf("aiSkillsFound", { count: _ai.skills.length, names: _ai.skills.map((k) => k.name).join(", ") }) : t("aiSkillsNone");
  el.classList.toggle("ai-kb-status--missing", dirs.length > 0 && !_ai.skills.length);
}

// Saved at once: the folder list is not a field of the form.
async function _aiSetSkillDirs(dirs) {
  _ai.settings = await _aiApi().aiSetSettings({ skillDirs: dirs });
  await _aiRenderSkills();
}

async function _aiAddSkillDir() {
  const dirs = _ai.settings?.skillDirs || [];
  const res = await window.electronAPI?.oscarChooseFolder?.(dirs[dirs.length - 1] || "");
  if (res?.path) await _aiSetSkillDirs([...dirs, res.path]);
}

async function _aiSaveSettings(extra = {}) {
  const api = _aiApi();
  if (!api) return;
  if (!_ai.formShown) { _ai.settings = await api.aiSetSettings(extra); _aiRenderHeader(); return; }
  const models = {}, baseUrls = {};
  document.querySelectorAll("#ai-settings-providers .ai-prov").forEach((fs) => {
    const p = fs.dataset.provider;
    models[p] = fs.querySelector(".ai-prov-model")?.value || "";
    if (p !== _AI_CLI) baseUrls[p] = fs.querySelector(".ai-prov-base")?.value || "";
  });
  const payload = {
    models, baseUrls,
    effort: _aiEl("ai-effort")?.value ?? "high",
    maxSteps: Number(_aiEl("ai-max-steps")?.value) || 25,
    maxOutput: Math.max(0, Number(_aiEl("ai-max-output")?.value) || 0),
    autoContinue: Math.max(0, Math.min(10, Number(_aiEl("ai-auto-continue")?.value ?? 3) | 0)),
    knowledgePath: _aiEl("ai-kb-path")?.value || "",
    skillDirs: _ai.settings?.skillDirs || [],
    imageModel: _aiEl("ai-image-model")?.value || "",
    cliPath: document.querySelector("#ai-settings-providers .ai-cli-path")?.value || "",
    ...extra,
  };
  _ai.settings = await api.aiSetSettings(payload);
  _aiRenderHeader();
  _aiRenderKbStatus();
}

async function _aiFetchModels(provider = _aiProvider()) {
  const api = _aiApi();
  if (!api || !_ai.settings?.hasKey?.[provider]) return;
  try {
    _ai.models[provider] = await api.aiListModels(provider);
    _aiFillModelSelect(provider);
    if (provider === _aiProvider()) _aiRenderHeader();
  } catch (_) {}
}

// The backend found the model unusable for the agent and remembered it: out of the lists, the
// stored choice back to the default.
async function _aiDropModel(p, model, error) {
  if (Array.isArray(_ai.models[p])) _ai.models[p] = _ai.models[p].filter((id) => id !== model);
  try { _ai.settings = await _aiApi().aiGetSettings(); } catch (_) {}
  _aiRenderHeader();
  _aiFillModelSelect(p);
  _aiNotice(tf("aiModelUnusable", { model, error }), "error");
}

// ── markdown (escaped first, so the model's text can never inject markup) ───

const _AI_KB_PATH = /^(?:knowledge\/)?sources\/[^\s<>]+\.(?:txt|md)$/;

function _aiInline(s) {
  return s
    .replace(/`([^`\n]+)`/g, (_, c) => (_AI_KB_PATH.test(c) ? `<a class="ai-kb-link" data-kb="${c}"><code>${c}</code></a>` : `<code>${c}</code>`))
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, txt, url) => `<a class="ai-ext" data-url="${url}">${txt}</a>`)
    .replace(/(?<![\w/>"=])((?:knowledge\/)?sources\/[\w./%()+\-]+?\.(?:txt|md))/g, (m) => `<a class="ai-kb-link" data-kb="${m}">${m}</a>`);
}

function _aiMarkdown(src) {
  const out = [];
  const lines = _aiEsc(src).split("\n");
  let i = 0, list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${_aiInline(para.join("<br>"))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+#.-]*)/);
    if (fence) {
      flushPara(); flushList();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<div class="ai-code"><div class="ai-code-bar"><span>${fence[1] || ""}</span><button type="button" class="ai-copy" aria-label="${_aiEsc(t("aiCopy"))}">${_aiEsc(t("aiCopy"))}</button></div><pre><code>${body.join("\n")}</code></pre></div>`);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const li = line.match(/^\s*(?:([-*])|(\d+)[.)])\s+(.*)/);
    if (h) { flushPara(); flushList(); out.push(`<h${Math.min(6, h[1].length + 2)}>${_aiInline(h[2])}</h${Math.min(6, h[1].length + 2)}>`); }
    else if (li) {
      flushPara();
      const kind = li[1] ? "ul" : "ol";
      if (list !== kind) { flushList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${_aiInline(li[3])}</li>`);
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line); }
    i++;
  }
  flushPara(); flushList();
  return out.join("");
}

// ── the thread ───────────────────────────────────────────────────────────────

function _aiThread() { return _aiEl("ai-thread"); }

function _aiScroll(force) {
  const th = _aiThread();
  if (!th) return;
  if (force || th.scrollHeight - th.scrollTop - th.clientHeight < 120) th.scrollTop = th.scrollHeight;
}

function _aiAppend(el) {
  _aiThread()?.appendChild(el);
  _aiScroll(true);
  return el;
}

const _AI_COPY_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>`;

// A copy button for a whole message: its raw text (Markdown for the assistant).
function _aiAddCopy(el, text) {
  if (!String(text || "").trim()) return;
  el._aiCopyText = String(text);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ai-msg-copy";
  btn.setAttribute("aria-label", t("aiCopyMessage"));
  btn.innerHTML = _AI_COPY_ICON;
  el.appendChild(btn);
}

function _aiUserBubble(text) {
  const el = document.createElement("div");
  el.className = "ai-msg ai-msg--user";
  const body = document.createElement("div");
  body.className = "ai-user-text";
  body.textContent = text;
  el.appendChild(body);
  _aiAddCopy(el, text);
  return el;
}

function _aiThinkingEl(text, open) {
  const d = document.createElement("details");
  d.className = "ai-think";
  if (open) d.open = true;
  d.innerHTML = `<summary>${_aiEsc(t("aiThinking"))}</summary><div class="ai-think-body"></div>`;
  const body = d.querySelector(".ai-think-body");
  body.textContent = text;
  // opened: the newest lines are the interesting ones
  d.addEventListener("toggle", () => { if (d.open) body.scrollTop = body.scrollHeight; });
  return d;
}

// Streams more thinking into a body; it stays at the bottom unless the user scrolled up to read.
function _aiThinkUpdate(body, text) {
  const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
  body.textContent = text;
  if (atEnd) body.scrollTop = body.scrollHeight;
}

function _aiToolCard(name, input) {
  const d = document.createElement("details");
  d.className = "ai-tool-card ai-tool-card--running";
  d.innerHTML = `<summary><span class="ai-tool-dot"></span><span class="ai-tool-name"></span></summary><pre class="ai-tool-out"></pre>`;
  d.querySelector(".ai-tool-name").textContent = _aiToolLabel(name, input);
  return d;
}

function _aiToolDone(card, result, isError, images) {
  card.classList.remove("ai-tool-card--running");
  card.classList.toggle("ai-tool-card--error", !!isError);
  const s = String(result);
  card.querySelector(".ai-tool-out").textContent = s.length > 6000 ? s.slice(0, 6000) + "\n…" : s;
  if (images?.length) {
    const img = document.createElement("img");
    img.className = "ai-shot";
    img.alt = "";
    img.src = `data:${images[0].media_type};base64,${images[0].data}`;
    card.appendChild(img);
    card.open = true;
  }
}

function _aiAssistantEl(content) {
  const el = document.createElement("div");
  el.className = "ai-msg ai-msg--assistant";
  for (const b of content || []) {
    if (b.type === "thinking" && b.text) el.appendChild(_aiThinkingEl(b.text, false));
    else if (b.type === "text" && b.text) {
      const div = document.createElement("div");
      div.className = "ai-text";
      div.innerHTML = _aiMarkdown(b.text);
      el.appendChild(div);
    }
  }
  _aiAddCopy(el, (content || []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n\n"));
  return el;
}

function _aiNotice(text, kind = "info") {
  const el = document.createElement("div");
  el.className = `ai-notice ai-notice--${kind}`;
  el.textContent = text;
  return _aiAppend(el);
}

// Rebuilds the thread from _ai.messages (after a restart).
function _aiRenderThread() {
  const th = _aiThread();
  if (!th) return;
  th.innerHTML = "";
  th.dataset.empty = t("aiEmpty");
  const cards = new Map();
  for (const m of _ai.messages) {
    if (m.role === "user") {
      for (const b of m.content || []) {
        if (b.type === "text" && !b.context) th.appendChild(_aiUserBubble(b.text.startsWith(_AI_QUEUED_PREFIX) ? b.text.slice(_AI_QUEUED_PREFIX.length) : b.text));
        if (b.type === "tool_result" && cards.has(b.tool_use_id)) _aiToolDone(cards.get(b.tool_use_id), b.content, b.is_error);
      }
    } else {
      const el = _aiAssistantEl(m.content);
      if (el.childNodes.length) th.appendChild(el);
      for (const b of m.content || []) {
        if (b.type !== "tool_use") continue;
        const card = _aiToolCard(b.name, b.input);
        cards.set(b.id, card);
        th.appendChild(card);
      }
    }
  }
  for (const card of cards.values()) card.classList.remove("ai-tool-card--running");
  _aiScroll(true);
}

// ── streaming ────────────────────────────────────────────────────────────────

function _aiLiveStart() {
  const el = _aiAppend(document.createElement("div"));
  el.className = "ai-msg ai-msg--assistant ai-msg--live";
  _ai.live = { el, text: "", thinking: "", textEl: null, thinkEl: null, raf: 0 };
}

function _aiOnStream(ev) {
  const live = _ai.live;
  if (!live || !ev || ev.id !== _ai.turnId) return;
  if (_ai.progress) _ai.progress.chars += String(ev.text || "").length;
  if (ev.kind === "text") { live.text += ev.text; if (_ai.phase !== t("aiWriting")) _aiStatus(t("aiWriting")); }
  else if (ev.kind === "thinking") { live.thinking += ev.text; if (_ai.phase !== t("aiThinking")) _aiStatus(t("aiThinking")); }
  else if (ev.kind === "tool") { _aiStatus(tf("aiWritingTool", { name: ev.text })); return; }
  if (live.raf) return;
  live.raf = requestAnimationFrame(() => {
    live.raf = 0;
    if (live.thinking) {
      if (!live.thinkEl) { live.thinkEl = _aiThinkingEl("", true); live.el.prepend(live.thinkEl); }
      _aiThinkUpdate(live.thinkEl.querySelector(".ai-think-body"), live.thinking);
    }
    if (live.text) {
      if (!live.textEl) { live.textEl = document.createElement("div"); live.textEl.className = "ai-text"; live.el.appendChild(live.textEl); }
      live.textEl.innerHTML = _aiMarkdown(live.text);
    }
    _aiScroll(false);
  });
}

function _aiLiveEnd(content) {
  const live = _ai.live;
  _ai.live = null;
  if (!live) return;
  if (live.raf) cancelAnimationFrame(live.raf);
  if (!content) { if (!live.text && !live.thinking) live.el.remove(); else live.el.classList.remove("ai-msg--live"); return; }
  const el = _aiAssistantEl(content);
  if (el.childNodes.length) live.el.replaceWith(el); else live.el.remove();
}

// ── the agent loop ───────────────────────────────────────────────────────────

// Progress line: phase (waiting / thinking / writing / tool), step of the prompt, elapsed time,
// characters received in this step.
function _aiStatus(text) {
  _ai.phase = text || "";
  _aiRenderProgress();
}

function _aiRenderProgress() {
  const el = _aiEl("ai-status");
  if (!el) return;
  const p = _ai.progress;
  if (!_ai.busy || !p) { el.textContent = _ai.phase || ""; return; }
  const parts = [_ai.phase || t("aiWorking")];
  if (p.step) parts.push(tf("aiStepOf", { n: p.step, max: p.max }));
  const secs = Math.floor((Date.now() - p.start) / 1000);
  parts.push(secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : `${secs} s`);
  if (p.chars) parts.push(tf("aiChars", { n: _aiTok(p.chars) }));
  el.textContent = parts.join(" · ");
}

function _aiSetBusy(busy) {
  _ai.busy = busy;
  const stop = _aiEl("ai-stop");
  if (stop) stop.hidden = !busy;
  _aiEl("ai-dialog")?.classList.toggle("ai-dialog--busy", busy);
  clearInterval(_ai.progressTimer);
  if (busy) {
    _ai.progress = { start: Date.now(), step: 0, max: 0, chars: 0 };
    _ai.progressTimer = setInterval(_aiRenderProgress, 500);
  } else {
    _ai.progress = null;
    _aiStatus("");
  }
}

function _aiSave() {
  try {
    const noImages = (k, v) => (k === "images" ? undefined : v);
    let s = JSON.stringify({ chatId: _ai.chatId, messages: _ai.messages, usage: _ai.usage }, noImages);
    // keep the newest part under ~3 MB (localStorage), cut at a user text message
    while (s.length > 3_000_000 && _ai.messages.length > 2) {
      let cut = _ai.messages.findIndex((m, i) => i > 0 && m.role === "user" && m.content?.some((b) => b.type === "text"));
      if (cut < 0) cut = _ai.messages.length;
      _ai.messages = _ai.messages.slice(cut);
      s = JSON.stringify({ chatId: _ai.chatId, messages: _ai.messages, usage: _ai.usage }, noImages);
    }
    localStorage.setItem(_AI_STORE, s);
  } catch (_) {}
  _aiChatPersistSoon();
}

// ── chat history (each conversation is a file; the open one is also in localStorage) ──

function _aiChatTitle(messages) {
  for (const m of messages || []) {
    if (m.role !== "user") continue;
    const b = (m.content || []).find((x) => x.type === "text" && !x.context);
    if (b) return String(b.text).replace(/\s+/g, " ").trim().slice(0, 80);
  }
  return "";
}

function _aiChatPersistSoon() {
  clearTimeout(_ai.persistTimer);
  _ai.persistTimer = setTimeout(_aiChatPersist, 800);
}

async function _aiChatPersist() {
  const api = _aiApi();
  if (!api?.aiChatSave || !_ai.messages.length) return;
  if (!_ai.chatId) _ai.chatId = crypto.randomUUID();
  const noImages = (k, v) => (k === "images" ? undefined : v);
  const chat = JSON.parse(JSON.stringify({ title: _aiChatTitle(_ai.messages), updated: Date.now(), messages: _ai.messages, usage: _ai.usage }, noImages));
  try { await api.aiChatSave(_ai.chatId, chat); } catch (_) {}
  if (!_aiEl("ai-history")?.hidden) _aiRenderHistory();
}

async function _aiRenderHistory() {
  const list = _aiEl("ai-history-list");
  const api = _aiApi();
  if (!list || !api?.aiChatList) return;
  let chats = [];
  try { chats = await api.aiChatList(); } catch (_) {}
  if (!chats.length) { list.innerHTML = `<div class="ai-history-empty">${_aiEsc(t("aiHistoryEmpty"))}</div>`; return; }
  list.innerHTML = chats.map((c) => {
    const u = c.usage || {};
    const tokens = tf("aiUsage", { input: _aiTok((u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0)), output: _aiTok(u.output || 0) });
    const date = c.updated ? new Date(c.updated).toLocaleString(typeof currentLanguage === "string" ? currentLanguage : undefined, { dateStyle: "short", timeStyle: "short" }) : "";
    return `<div class="ai-history-item${c.id === _ai.chatId ? " ai-history-item--current" : ""}" data-id="${_aiEsc(c.id)}" role="button" tabindex="0">
      <div class="ai-history-name">${_aiEsc(c.title || t("aiHistoryUntitled"))}</div>
      <div class="ai-history-meta">${_aiEsc(date)} · ${_aiEsc(tf("aiHistoryMessages", { n: c.count }))} · ${_aiEsc(tokens)}</div>
      <button type="button" class="ai-history-del ai-xbtn" aria-label="${_aiEsc(t("aiHistoryDelete"))}">×</button>
    </div>`;
  }).join("");
}

async function _aiToggleHistory(show) {
  const panel = _aiEl("ai-history");
  if (!panel) return;
  panel.hidden = show === undefined ? !panel.hidden : !show;
  // inline too: a cached stylesheet without the [hidden] rule would keep the panel on screen
  panel.style.display = panel.hidden ? "none" : "";
  _aiEl("ai-history-btn")?.setAttribute("aria-pressed", String(!panel.hidden));
  _aiEl("ai-history-btn")?.classList.toggle("ai-tool--active", !panel.hidden);
  if (!panel.hidden) await _aiRenderHistory();
}

async function _aiOpenChat(id) {
  if (_ai.busy || id === _ai.chatId) { _aiToggleHistory(false); return; }
  let chat;
  try { chat = await _aiApi().aiChatLoad(id); } catch (e) { _aiNotice(tf("aiError", { error: e?.message || e }), "error"); return; }
  clearTimeout(_ai.persistTimer);
  await _aiChatPersist();
  _ai.chatId = id;
  _ai.messages = Array.isArray(chat?.messages) ? chat.messages : [];
  _ai.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, ...(chat?.usage || {}) };
  _aiSave();
  _aiToggleHistory(false);
  _aiRenderThread();
  _aiRenderUsage();
}

async function _aiDeleteChat(id) {
  if (!(await _showConfirm(t("aiHistoryDeleteConfirm")))) return;
  try { await _aiApi().aiChatDelete(id); } catch (_) {}
  if (id === _ai.chatId) _ai.chatId = "";
  _aiRenderHistory();
}

// The provider cannot be used yet: its key is missing, or the CLI is not installed.
function _aiNoKeyText(p) {
  return p === _AI_CLI ? t("aiCliMissing") : tf("aiNoKey", { provider: _AI_PROVIDER_NAMES[p] || p });
}

function _aiErrorText(res) {
  const e = String(res?.error || "");
  if (e === "noKey") return _aiNoKeyText(res.provider);
  if (e === "cliLogin") return t("aiCliLogin");
  if (e === "cancelled") return t("aiStopped");
  return tf("aiError", { error: e });
}

// The conversation as sent: screenshots only in the newest tool results (they cost tokens).
function _aiRequestMessages() {
  let kept = 0;
  const out = _ai.messages.slice();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role !== "user" || !m.content?.some((b) => b.images?.length)) continue;
    out[i] = { ...m, content: m.content.map((b) => {
      if (!b.images?.length) return b;
      if (kept < _AI_IMAGES_KEPT) { kept++; return b; }
      const { images, ...rest } = b;
      return { ...rest, content: rest.content + "\n[an older screenshot was left out]" };
    }) };
  }
  return out;
}

async function _aiRun() {
  const api = _aiApi();
  const maxSteps = _ai.settings?.maxSteps || 25;
  _aiSetBusy(true);
  _ai.stop = false;
  _ai.run = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, steps: 0 };
  let continued = 0;
  try {
    await _aiLoadSkills();
    for (let step = 1; step <= maxSteps; step++) {
      _ai.turnId = crypto.randomUUID();
      if (_ai.progress) Object.assign(_ai.progress, { step, max: maxSteps, chars: 0 });
      _aiStatus(t("aiWorking"));
      _aiLiveStart();
      const res = await api.aiChat({
        id: _ai.turnId,
        provider: _aiProvider(),
        model: _aiModel(),
        system: _aiSystemPrompt() + _aiSkillsPrompt(),
        messages: _aiRequestMessages(),
        tools: _aiTools(),
      });
      if (!res?.ok) {
        _aiLiveEnd(null);
        if (res?.unusableModel) { _aiDropModel(res.provider, res.unusableModel, res.error); return; }
        _aiNotice(_aiErrorText(res), res?.error === "cancelled" ? "info" : "error");
        if (res?.error === "noKey") _aiShowSettings();
        return;
      }
      _aiLiveEnd(res.content);
      for (const k of ["input", "output", "cacheRead", "cacheWrite"]) {
        _ai.usage[k] += res.usage?.[k] || 0;
        _ai.run[k] += res.usage?.[k] || 0;
      }
      _ai.run.steps++;
      const ctx = (res.usage?.input || 0) + (res.usage?.cacheRead || 0) + (res.usage?.cacheWrite || 0);
      if (ctx) _ai.usage.context = ctx + (res.usage?.output || 0);
      _aiRenderUsage();
      _ai.messages.push({ role: "assistant", content: res.content, raw: res.raw, provider: res.provider, model: res.model });
      _aiSave();

      const uses = (res.content || []).filter((b) => b.type === "tool_use");
      if (res.stopReason === "refusal") { _aiNotice(t("aiRefused"), "error"); return; }
      if (res.stopReason === "max_tokens" && !uses.length) {
        const allowed = _ai.settings?.autoContinue ?? 3;
        if (continued < allowed && step < maxSteps) {
          continued++;
          _aiNotice(tf("aiContinuing", { n: continued, max: allowed }));
          _ai.messages.push({ role: "user", content: [{ type: "text", context: true,
            text: "[Your answer was cut off at the output limit. Continue exactly where it stopped, without repeating what you already wrote. If you were about to call a tool, call it now with a shorter input (split a long file into several edits).]" }] });
          _aiSave();
          continue;
        }
        _aiNotice(t("aiMaxTokens"), "error");
        return;
      }
      if (!uses.length) {
        if (!_ai.queue?.length || _ai.stop || step === maxSteps) return;
        _ai.messages.push({ role: "user", content: [{ type: "text", text: _aiContextLine(), context: true }, ..._aiTakeQueue()] });
        _aiSave();
        continue;
      }

      // every tool_use needs its tool_result, even when stopped
      const results = [];
      for (const u of uses) {
        const card = _aiAppend(_aiToolCard(u.name, u.input));
        let out, isError = false;
        if (_ai.stop) { out = "Stopped by the user."; isError = true; }
        else if (u.invalid) { out = "The tool input was not valid JSON (possibly cut off). Call the tool again with valid, complete arguments."; isError = true; }
        else {
          _aiStatus(tf("aiCallingTool", { name: u.name }));
          try {
            out = await _aiToolTurn(() => _ai.stop ? { text: "Stopped by the user.", isError: true } : _aiRunTool(u.name, u.input || {}));
          }
          catch (e) { out = String(e?.message || e); isError = true; }
        }
        let images;
        if (out && typeof out === "object") {
          images = out.images?.length ? out.images : undefined;
          isError = isError || !!out.isError;
          out = out.text;
        }
        _aiToolDone(card, out, isError, images);
        results.push({ type: "tool_result", tool_use_id: u.id, content: String(out), is_error: isError, ...(images ? { images } : {}) });
      }
      if (!_ai.stop && _ai.queue?.length) results.push(..._aiTakeQueue());
      _ai.messages.push({ role: "user", content: results });
      _aiSave();
      if (_ai.stop) { _aiNotice(t("aiStopped")); return; }
      if (step === maxSteps) _aiNotice(tf("aiStepLimit", { n: maxSteps }));
    }
  } catch (e) {
    _aiLiveEnd(null);
    _aiNotice(tf("aiError", { error: e?.message || e }), "error");
  } finally {
    _ai.turnId = null;
    _aiRunUsageLine(_ai.run);
    _ai.run = null;
    _aiRestoreQueue();
    _aiSetBusy(false);
  }
}

const _AI_QUEUED_PREFIX = "[The user wrote this while you were working:]\n";

// Messages written while the agent works: they go to the model with the next step (after the running tool
// calls), the bubble stays dimmed until then.
function _aiQueueMessage(text) {
  const bubble = _aiUserBubble(text);
  bubble.classList.add("ai-msg--queued");
  _aiAppend(bubble);
  (_ai.queue ||= []).push({ text, bubble });
}

// The queued messages as text blocks (and the bubbles become normal).
function _aiTakeQueue() {
  const q = _ai.queue || [];
  _ai.queue = [];
  return q.map(({ text, bubble }) => {
    bubble.classList.remove("ai-msg--queued");
    return { type: "text", text: _AI_QUEUED_PREFIX + text };
  });
}

// A run that ended with queued messages left: they are not lost, they go back into the input box.
function _aiRestoreQueue() {
  const q = _ai.queue || [];
  if (!q.length) return;
  _ai.queue = [];
  for (const { bubble } of q) bubble.remove();
  const input = _aiEl("ai-input");
  if (input) input.value = [...q.map((m) => m.text), input.value].filter(Boolean).join("\n\n");
}

async function _aiSend() {
  const input = _aiEl("ai-input");
  const text = (input?.value || "").trim();
  if (!text) return;
  if (_ai.busy) {
    input.value = "";
    _aiQueueMessage(text);
    return;
  }
  if (!_aiApi()) { _aiNotice(t("aiNeedsDesktop"), "error"); return; }
  if (!_ai.settings) await _aiLoadSettings();
  if (!_ai.settings?.hasKey?.[_aiProvider()]) {
    _aiNotice(_aiNoKeyText(_aiProvider()), "error");
    _aiShowSettings();
    return;
  }
  input.value = "";
  _ai.autoApprove = false;
  _aiAppend(_aiUserBubble(text));
  const content = [{ type: "text", text: _aiContextLine(), context: true }];
  // VA searches the knowledge base for every request, so models that seldom call kb_search on their own
  // (DeepSeek) still see where the syntax / technique is documented
  content.push({ type: "text", text });
  const kb = await _aiKbHints(text);
  if (kb) content.push({ type: "text", text: kb, context: true });
  _ai.messages.push({ role: "user", content });
  _aiSave();
  await _aiRun();
}

function _aiStop() {
  if (!_ai.busy) return;
  _ai.stop = true;
  _ai.pending?.(false);
  if (_ai.turnId) _aiApi()?.aiCancel(_ai.turnId);
}

async function _aiNewChat() {
  if (_ai.busy) {
    _aiStop();
    for (let i = 0; i < 100 && _ai.busy; i++) await new Promise((r) => setTimeout(r, 100));
    if (_ai.busy) return;
  }
  clearTimeout(_ai.persistTimer);
  await _aiChatPersist();
  _ai.chatId = "";
  _ai.messages = [];
  _ai.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0 };
  _aiSave();
  _aiRenderThread();
  _aiRenderUsage();
  _aiEl("ai-input")?.focus();
}

// ── the window ───────────────────────────────────────────────────────────────

// The AI settings are a tab of VA's Settings dialog (#hw-settings-ai).
async function _aiShowSettings() {
  const dlg = _aiEl("hardware-settings-dialog");
  if (!dlg) return;
  if (!dlg.open) _aiEl("hardware-settings-btn")?.click();
  _aiEl("hw-settings-tab-ai")?.click();
  await _aiLoadSettings();
  _aiRenderSettings();
}

function _aiSyncButton() {
  const btn = _aiEl("ai-btn");
  const open = !!_aiEl("ai-dialog")?.open;
  btn?.classList.toggle("main-tb-btn--active", open);
  btn?.setAttribute("aria-pressed", String(open));
}

// The window's place: kept here (the app's dialog positions load later than the window reopens).
function _aiWinLoad() {
  try { return JSON.parse(localStorage.getItem("c64va-ai-window") || "null"); } catch (_) { return null; }
}

function _aiWinApply() {
  const dlg = _aiEl("ai-dialog");
  const pos = _aiWinLoad();
  if (!dlg || !Number.isFinite(pos?.left) || !Number.isFinite(pos?.top)) return;
  const w = dlg.offsetWidth || 0, h = dlg.offsetHeight || 0;
  const left = w ? Math.max(8 - w + 120, Math.min(pos.left, window.innerWidth - 120)) : pos.left;
  const top = h ? Math.max(0, Math.min(pos.top, window.innerHeight - 40)) : pos.top;
  Object.assign(dlg.style, { position: "fixed", margin: "0", transform: "none", left: left + "px", top: top + "px" });
}

function _aiWinSave() {
  const dlg = _aiEl("ai-dialog");
  if (!dlg?.open) return;
  const r = dlg.getBoundingClientRect();
  const pos = { left: Math.round(r.left), top: Math.round(r.top) };
  try { localStorage.setItem("c64va-ai-window", JSON.stringify(pos)); } catch (_) {}
  if (typeof _editorDialogPositions === "object" && _editorDialogPositions) _editorDialogPositions["ai-dialog"] = pos;
}

async function _aiOpen() {
  const dlg = _aiEl("ai-dialog");
  if (!dlg) return;
  if (dlg.open) { dlg.close(); return; }
  dlg._applyPosition?.();
  _aiWinApply();
  dlg.show();
  _aiWinApply();
  // the app's toggle handler places dragged dialogs two frames later: ours wins after it
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(_aiWinApply)));
  _aiSyncButton();
  try { localStorage.setItem("c64va-ai-open", "1"); } catch (_) {}
  await _aiLoadSettings();
  _aiRenderHeader();
  if (!_aiApi()) _aiNotice(t("aiNeedsDesktop"), "error");
  else if (!_ai.settings?.hasKey?.[_aiProvider()]) _aiNotice(_aiNoKeyText(_aiProvider()), "error");
  else _aiFetchModels();
  _aiEl("ai-input")?.focus();
}

function _aiShowKbFile(path) {
  const api = _aiApi();
  const box = _aiEl("ai-viewer");
  if (!api || !box) return;
  api.aiKbRead(path, 1, 500).then((v) => {
    _aiEl("ai-viewer-title").textContent = v.path;
    _aiEl("ai-viewer-body").textContent = v.text;
    box.hidden = false;
  }).catch((e) => _aiNotice(String(e), "error"));
}

function _aiApplyTranslations() {
  const set = (id, key, attr) => {
    const el = _aiEl(id);
    if (!el) return;
    if (attr) el.setAttribute(attr, t(key)); else el.textContent = t(key);
  };
  set("ai-title", "aiTitle");
  set("ai-btn", "aiTitle", "aria-label");
  set("ai-new", "aiNewChat", "aria-label");
  set("ai-new-label", "aiNewChatShort");
  set("ai-history-btn", "aiHistory", "aria-label");
  set("ai-history-title", "aiHistoryTitle");
  set("ai-settings-btn", "aiSettings", "aria-label");
  set("ai-x", "aiClose", "aria-label");
  set("ai-send", "aiSend", "aria-label");
  set("ai-stop", "aiStop", "aria-label");
  set("ai-input", "aiPlaceholder", "placeholder");
  set("hw-settings-tab-ai", "aiSettingsTab");
  set("ai-providers-label", "aiProviders");
  set("ai-agent-label", "aiAgentSection");
  set("ai-effort-label", "aiEffort");
  set("ai-max-steps-label", "aiMaxSteps");
  set("ai-max-output-label", "aiMaxOutput");
  set("ai-auto-continue-label", "aiAutoContinue");
  set("ai-image-model-label", "aiImageModel");
  set("ai-image-note", "aiImageNote");
  set("ai-kb-label", "aiKbPath");
  set("ai-skills-label", "aiSkills");
  set("ai-skill-add", "aiSkillAdd");
  set("ai-settings-note", "aiSettingsNote");
  set("ai-viewer-close", "aiClose", "aria-label");
  const eff = _aiEl("ai-effort");
  if (eff) {
    const labels = { "": t("aiEffortDefault"), low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
    for (const o of eff.options) o.textContent = labels[o.value] ?? o.value;
  }
  const th = _aiThread();
  if (th) th.dataset.empty = t("aiEmpty");
  if (_ai.settings) _aiRenderHeader();
  if (_aiEl("hw-settings-ai") && !_aiEl("hw-settings-ai").hidden) _aiRenderSettings();
  globalThis._mcpApplyTranslations?.();
}

function setupAiAgent() {
  const dlg = _aiEl("ai-dialog");
  if (!dlg) return;
  try {
    const saved = JSON.parse(localStorage.getItem(_AI_STORE) || "null");
    if (Array.isArray(saved?.messages)) _ai.messages = saved.messages;
    if (saved?.usage) _ai.usage = { ..._ai.usage, ...saved.usage };
    if (typeof saved?.chatId === "string") _ai.chatId = saved.chatId;
  } catch (_) {}
  _aiApi()?.onAiStream?.(_aiOnStream);

  _aiEl("ai-btn")?.addEventListener("click", () => _aiOpen());
  dlg.addEventListener("close", () => {
    _aiSyncButton();
    try { localStorage.setItem("c64va-ai-open", "0"); } catch (_) {}
  });
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); if (_ai.busy) _aiStop(); else dlg.close(); }
  });
  _aiEl("ai-x")?.addEventListener("click", () => dlg.close());
  _aiEl("ai-send")?.addEventListener("click", _aiSend);
  _aiEl("ai-stop")?.addEventListener("click", _aiStop);
  _aiEl("ai-new")?.addEventListener("click", _aiNewChat);
  if (_aiEl("ai-history")?.hidden) _aiEl("ai-history").style.display = "none";
  _aiEl("ai-history-btn")?.addEventListener("click", () => _aiToggleHistory());
  _aiEl("ai-history-close")?.addEventListener("click", (e) => { e.stopPropagation(); _aiToggleHistory(false); });
  // Esc or a click outside the panel closes it
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !_aiEl("ai-history")?.hidden) { e.preventDefault(); e.stopPropagation(); _aiToggleHistory(false); }
  });
  dlg.addEventListener("pointerdown", (e) => {
    const panel = _aiEl("ai-history");
    if (panel && !panel.hidden && !panel.contains(e.target) && !e.target.closest("#ai-history-btn")) _aiToggleHistory(false);
  });
  _aiEl("ai-history-list")?.addEventListener("click", (e) => {
    const item = e.target.closest(".ai-history-item");
    if (!item) return;
    if (e.target.closest(".ai-history-del")) _aiDeleteChat(item.dataset.id);
    else _aiOpenChat(item.dataset.id);
  });
  _aiEl("ai-history-list")?.addEventListener("keydown", (e) => {
    const item = e.target.closest(".ai-history-item");
    if (item && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); _aiOpenChat(item.dataset.id); }
  });
  _aiEl("ai-settings-btn")?.addEventListener("click", () => _aiShowSettings());
  _aiEl("hw-settings-tab-ai")?.addEventListener("click", async () => { await _aiLoadSettings(); _aiRenderSettings(); });
  _aiEl("hardware-settings-dialog")?.addEventListener("close", async () => {
    if (!_ai.formShown) return;
    await _aiSaveSettings();
    _aiRenderHeader();
    _aiFetchModels();
  });
  _aiEl("ai-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); _aiSend(); }
  });
  _aiEl("ai-provider")?.addEventListener("change", async (e) => {
    await _aiSaveSettings({ provider: e.target.value });
    _aiFetchModels();
  });
  _aiEl("ai-model")?.addEventListener("change", async (e) => {
    const p = _aiProvider();
    _ai.settings.models = { ..._ai.settings.models, [p]: e.target.value.trim() };
    _ai.settings = await _aiApi().aiSetSettings({ models: { [p]: e.target.value.trim() } });
    _aiRenderHeader();
  });
  for (const id of ["ai-effort", "ai-max-steps", "ai-max-output", "ai-auto-continue", "ai-kb-path", "ai-image-model"]) _aiEl(id)?.addEventListener("change", () => _aiSaveSettings());

  _aiEl("ai-skill-add")?.addEventListener("click", _aiAddSkillDir);
  _aiEl("ai-skill-dirs")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-skill-del]");
    if (b) _aiSetSkillDirs((_ai.settings?.skillDirs || []).filter((_, i) => i !== +b.dataset.skillDel));
  });
  _aiEl("ai-settings-providers")?.addEventListener("click", async (e) => {
    const fs = e.target.closest(".ai-prov");
    if (!fs) return;
    const p = fs.dataset.provider;
    if (e.target.closest(".ai-link")) { window.electronAPI?.openExternal(e.target.closest(".ai-link").dataset.url); return; }
    if (e.target.closest(".ai-key-check")) { _aiCheckKey(fs, p); return; }
    if (e.target.closest(".ai-key-save")) {
      const key = fs.querySelector(".ai-key")?.value.trim();
      if (!key) return;
      _ai.settings = await _aiApi().aiSetKey(p, key);
      await _aiSaveSettings({ provider: p });
      _ai.models[p] = null;
      if (p === "openai") _ai.imageModels = null;
      _aiRenderSettings();
      return;
    }
    if (e.target.closest(".ai-key-del")) {
      _ai.settings = await _aiApi().aiSetKey(p, "");
      _ai.models[p] = null;
      if (p === "openai") _ai.imageModels = null;
      _aiRenderSettings();
      _aiRenderHeader();
    }
  });
  _aiEl("ai-settings-providers")?.addEventListener("change", (e) => {
    if (e.target.matches(".ai-cli-path")) { _ai.models[_AI_CLI] = null; _aiSaveSettings().then(_aiRenderSettings); return; }
    if (e.target.matches(".ai-prov-model, .ai-prov-base")) _aiSaveSettings();
  });

  _aiThread()?.addEventListener("click", (e) => {
    const msgCopy = e.target.closest(".ai-msg-copy");
    if (msgCopy) {
      const text = msgCopy.closest(".ai-msg")?._aiCopyText || "";
      navigator.clipboard?.writeText(text).then(() => {
        msgCopy.classList.add("ai-msg-copy--done");
        msgCopy.setAttribute("aria-label", t("aiCopied"));
        setTimeout(() => { msgCopy.classList.remove("ai-msg-copy--done"); msgCopy.setAttribute("aria-label", t("aiCopyMessage")); }, 1200);
      }).catch(() => {});
      return;
    }
    const copy = e.target.closest(".ai-copy");
    if (copy) {
      const code = copy.closest(".ai-code")?.querySelector("code")?.textContent || "";
      navigator.clipboard?.writeText(code).then(() => { copy.textContent = t("aiCopied"); setTimeout(() => { copy.textContent = t("aiCopy"); }, 1200); }).catch(() => {});
      return;
    }
    const kb = e.target.closest(".ai-kb-link");
    if (kb) { _aiShowKbFile(kb.dataset.kb); return; }
    const ext = e.target.closest(".ai-ext");
    if (ext) window.electronAPI?.openExternal(ext.dataset.url);
  });
  _aiEl("ai-viewer-close")?.addEventListener("click", () => { _aiEl("ai-viewer").hidden = true; });

  // the window keeps its size (CSS resize)
  const card = dlg.querySelector(".ai-card");
  try {
    const size = JSON.parse(localStorage.getItem("c64va-ai-size") || "null");
    if (card && size?.w && size?.h) { card.style.width = size.w + "px"; card.style.height = size.h + "px"; }
  } catch (_) {}
  // a corner grip: the CSS resize corner does not work in the macOS WebKit
  if (card && typeof _sidSetupResizeHandle === "function") {
    card.style.resize = "none";
    _sidSetupResizeHandle(card, () => {
      try { localStorage.setItem("c64va-ai-size", JSON.stringify({ w: card.offsetWidth, h: card.offsetHeight })); } catch (_) {}
      _aiWinSave();
    });
  }
  if (card && typeof ResizeObserver === "function") {
    let timer = 0;
    new ResizeObserver(() => {
      if (!dlg.open) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        try { localStorage.setItem("c64va-ai-size", JSON.stringify({ w: card.offsetWidth, h: card.offsetHeight })); } catch (_) {}
      }, 300);
    }).observe(card);
  }

  _aiApplyTranslations();
  _aiRenderThread();
  // the place: saved when a drag ends
  let dragging = false;
  dlg.querySelector(".ai-hdr")?.addEventListener("pointerdown", () => { dragging = true; });
  document.addEventListener("pointerup", () => { if (dragging) { dragging = false; setTimeout(_aiWinSave, 0); } }, true);
  window.addEventListener("resize", () => { if (dlg.open) _aiWinApply(); });
  // reopens after the start-up (splash, start window and other modal dialogs) is over
  if (localStorage.getItem("c64va-ai-open") === "1") {
    let tries = 0;
    const reopen = () => {
      if (dlg.open) return;
      if (document.querySelector("dialog[open]:modal") && ++tries < 120) { setTimeout(reopen, 500); return; }
      _aiOpen();
    };
    setTimeout(reopen, 600);
  }
}

globalThis._aiApplyTranslations = _aiApplyTranslations;

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setupAiAgent);
else setupAiAgent();
