// AI assistant (www/ai-agent.js): the agent loop against a fake provider, the tools that read the
// editors, and the markdown renderer (escaping first).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function stub() {
  const fn = function () { return stub(); };
  return new Proxy(fn, {
    get(target, key) {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === "then") return undefined;
      if (["value", "textContent", "innerHTML", "className"].includes(key)) return "";
      if (key === "dataset") return {};
      if (key === "classList") return { add() {}, remove() {}, toggle() {}, contains() { return false; } };
      if (key === "childNodes") return [1];
      return stub();
    },
    set() { return true; },
  });
}

function load(chat) {
  const storage = {};
  const calls = [];
  const ctx = {
    console, JSON, Math, String, Number, Array, Object, Promise, Map, Set, Error, RegExp,
    crypto: { randomUUID: (() => { let n = 0; return () => "turn-" + (++n); })() },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    localStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); } },
    document: { readyState: "complete", getElementById: () => null, createElement: () => stub(), querySelectorAll: () => [], activeElement: null },
    t: (k) => k,
    tf: (k, v) => k + JSON.stringify(v),
    tabs: [{ id: "a", name: "main.asm", editorMode: "expert", filePath: "/p/game/main.asm" }],
    activeTabId: "a",
    expertMode: true,
    ultimateBasicMode: false,
    assemblerSyntax: "kick",
    workingFolder: "",
    _tabSigText: () => "* = $0801\nlda #$00\nsta $d020\nrts",
    _bmText: () => "* = $0801\nlda #$00\nsta $d020\nrts",
    _bmCaretLine: () => 2,
    expertEditor: { value: "", selectionStart: 0, selectionEnd: 0 },
    _normFilePath: (p) => String(p || "").replace(/\\/g, "/").toLowerCase(),
    _vcLineDiff: (a, b) => a.split("\n").filter((l) => !b.split("\n").includes(l)).map((l) => "-" + l)
      .concat(b.split("\n").filter((l) => !a.split("\n").includes(l)).map((l) => "+" + l)).join("\n"),
    _tabNeedsSaveAsk: () => false,
    reloaded: [],
    _vcReloadTabsFromDisk: async (list) => { ctx.reloaded.push(...list.map((x) => x.id)); return []; },
    disk: {},
    written: [],
  };
  ctx.window = {
    electronAPI: {
      aiChat: async (req) => { calls.push(JSON.parse(JSON.stringify(req))); return chat(req, calls.length); },
      aiCancel() {},
      aiGetSettings: async () => ({ provider: "anthropic", models: {}, hasKey: { anthropic: true }, maxSteps: 5 }),
      aiFsRead: async () => { throw new Error("disk read not expected"); },
      aiFsGet: async (root, p) => ({ path: root + "/" + p, text: ctx.disk[p] ?? null }),
      aiFsBinGet: async (root, p) => ctx.bins?.[p] ?? null,
      aiFsBinWrite: async (root, p, bytes) => { (ctx.bins ||= {})[p] = Array.from(bytes); return root + "/" + p; },
      aiFsWrite: async (root, p, content) => { ctx.written.push([p, content]); ctx.disk[p] = content; return root + "/" + p; },
      aiKbSearch: async (q) => [{ path: "sources/codebase64/pages/x.txt", line: 3, score: 9, title: "X", snippet: "raster " + q }],
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "www", "ai-agent.js"), "utf8"), ctx);
  // the project open now (live state, not the remembered one)
  vm.runInContext(`var _expertProjectData = { name: "game", files: [], _projPath: "/p/game/game.proj" };`, ctx);
  storage["c64va-open-project"] = JSON.stringify({ path: "/old/stale.proj", kind: "ub" });
  return { ctx, calls, run: (code) => vm.runInContext(code, ctx) };
}

test("the loop runs the model's tool calls and sends back their results", async () => {
  const app = load((req, n) => {
    if (n === 1) {
      return { ok: true, provider: "anthropic", stopReason: "tool_use", usage: { input: 10, output: 5 },
        content: [{ type: "text", text: "Reading." }, { type: "tool_use", id: "t1", name: "read_file", input: { path: "main.asm", from: 2, lines: 2 } },
          { type: "tool_use", id: "t2", name: "kb_search", input: { query: "border" } }],
        raw: [{ type: "text", text: "Reading." }] };
    }
    return { ok: true, provider: "anthropic", stopReason: "end_turn", usage: { input: 20, output: 7 }, content: [{ type: "text", text: "Done." }], raw: [] };
  });
  app.run(`document.getElementById = (id) => id === "ai-input" ? { value: "why is the border black?", focus() {} } : null;`);
  await app.run("_aiLoadSettings().then(_aiSend)");
  const msgs = app.run("_ai.messages");
  assert.equal(app.calls.length, 2);
  assert.equal(msgs.length, 4);
  assert.match(msgs[0].content[0].text, /^\[VA context — editor: expert; assembler: VMA; project: \/p\/game\/game\.proj/);
  assert.equal(msgs[0].content.find((b) => !b.context).text, "why is the border black?");
  // the open tab is read from the editor, lines 2-3 numbered
  const results = msgs[2].content;
  assert.equal(results[0].tool_use_id, "t1");
  assert.match(results[0].content, /open in the editor/);
  assert.match(results[0].content, /2\| lda #\$00\n3\| sta \$d020/);
  assert.equal(results[1].tool_use_id, "t2");
  assert.match(results[1].content, /sources\/codebase64\/pages\/x\.txt/);
  // the second request carries the whole conversation and the tools
  assert.equal(app.calls[1].messages.length, 3);
  assert.ok(app.calls[1].tools.some((t) => t.name === "kb_search"));
  assert.match(app.calls[1].system, /C64 Assembly Expert/);
  assert.deepEqual({ ...app.run("_ai.usage") }, { input: 30, output: 12, cacheRead: 0, cacheWrite: 0, context: 27 });
  assert.equal(app.run("_ai.run"), null);
});

test("a tool error and an invalid tool input go back as error results", async () => {
  const app = load((req, n) => n === 1
    ? { ok: true, provider: "openai", stopReason: "tool_use", usage: {},
        content: [{ type: "tool_use", id: "a", name: "nope", input: {} }, { type: "tool_use", id: "b", name: "read_file", input: {}, invalid: true }], raw: {} }
    : { ok: true, provider: "openai", stopReason: "end_turn", usage: {}, content: [{ type: "text", text: "ok" }], raw: {} });
  app.run(`_ai.messages.push({ role: "user", content: [{ type: "text", text: "x" }] });`);
  await app.run("_aiLoadSettings().then(_aiRun)");
  const res = app.run("_ai.messages[2].content");
  assert.equal(res.length, 2);
  assert.ok(res.every((r) => r.is_error));
  assert.match(res[0].content, /Unknown tool/);
  assert.match(res[1].content, /not valid JSON/);
});

test("the loop stops at the step limit and on a missing key", async () => {
  const app = load(() => ({ ok: true, provider: "anthropic", stopReason: "tool_use", usage: {}, content: [{ type: "tool_use", id: "x", name: "project_info", input: {} }], raw: [] }));
  app.run(`_ai.messages.push({ role: "user", content: [{ type: "text", text: "loop" }] });`);
  await app.run("_aiLoadSettings().then(_aiRun)");
  assert.equal(app.calls.length, 5);
  const info = JSON.parse(app.run("_ai.messages[2].content[0].content"));
  assert.equal(info.root, "/p/game");
  assert.equal(info.activeFile.path, "main.asm");

  const noKey = load(() => ({ ok: false, error: "noKey", provider: "anthropic" }));
  noKey.run(`_ai.messages.push({ role: "user", content: [{ type: "text", text: "x" }] });`);
  await noKey.run("_aiLoadSettings().then(_aiRun)");
  assert.equal(noKey.run("_ai.messages.length"), 1);
  assert.equal(noKey.run("_ai.busy"), false);
});

test("the Claude Code CLI needs no key: its errors and its settings box speak of the CLI", async () => {
  const app = load(() => ({}));
  assert.equal(app.run(`_aiErrorText({ error: "noKey", provider: "claude-cli" })`), "aiCliMissing");
  assert.equal(app.run(`_aiErrorText({ error: "cliLogin", provider: "claude-cli" })`), "aiCliLogin");
  const el = () => ({ value: "", hidden: true, className: "", textContent: "", disabled: false });
  app.ctx.fs = { parts: { ".ai-key-status": el(), ".ai-key-check": el() }, querySelector(q) { return this.parts[q] || null; } };
  app.ctx.document.querySelector = () => null;
  app.ctx.window.electronAPI.aiListModels = async () => ["opus", "sonnet"];
  const status = () => app.ctx.fs.parts[".ai-key-status"].textContent;
  app.run(`_ai.settings = { hasKey: { "claude-cli": false } }`);
  await app.run(`_aiCheckKey(fs, "claude-cli")`);
  assert.equal(status(), "aiCliMissing");
  app.run(`_ai.settings = { hasKey: { "claude-cli": true }, cliFound: "/bin/claude" }`);
  await app.run(`_aiCheckKey(fs, "claude-cli")`);
  assert.equal(status(), 'aiCliOk{"path":"/bin/claude"}');
  assert.deepEqual([...app.run(`_ai.models["claude-cli"]`)], ["opus", "sonnet"]);
});

test("markdown escapes the model's text and links knowledge base paths", () => {
  const app = load(() => ({}));
  const html = app.run("_aiMarkdown");
  const out = html("Hi <img src=x onerror=alert(1)> **b**\n\n```asm\nlda #<label\n```\n- see `sources/codebase64/pages/base__raster.txt`\n- [VICE](https://vice-emu.sourceforge.io)");
  assert.ok(!out.includes("<img"));
  assert.match(out, /&lt;img src=x/);
  assert.match(out, /<strong>b<\/strong>/);
  assert.match(out, /<pre><code>lda #&lt;label<\/code><\/pre>/);
  assert.match(out, /<a class="ai-kb-link" data-kb="sources\/codebase64\/pages\/base__raster\.txt"><code>/);
  assert.match(out, /<a class="ai-ext" data-url="https:\/\/vice-emu\.sourceforge\.io">VICE<\/a>/);
  assert.ok(!html('[x](javascript:alert(1))').includes("data-url"));
});

test("edit_file shows the change, writes it after approval and reloads the open tab", async () => {
  const app = load(() => ({}));
  app.run(`_aiConfirmChange = async (c) => { globalThis.asked = c; return true; };`);
  const out = await app.run(`_aiRunTool("edit_file", { path: "main.asm", old_text: "lda #$00", new_text: "lda #$06" })`);
  assert.match(out, /Changed main\.asm \(\+1 −1 lines\) and saved it to disk\. Its open tab shows the new content\./);
  assert.deepEqual(app.ctx.written[0], ["main.asm", "* = $0801\nlda #$06\nsta $d020\nrts"]);
  assert.deepEqual([...app.ctx.reloaded], ["a"]);
  assert.equal(app.run("asked.path"), "main.asm");
  assert.equal(app.run("asked.isNew"), false);
});

test("a rejected change writes nothing; a missing or ambiguous old_text is an error", async () => {
  const app = load(() => ({}));
  app.run(`_aiConfirmChange = async () => false;`);
  const out = await app.run(`_aiRunTool("write_file", { path: "main.asm", content: "rts" })`);
  assert.equal(out.rejected, true);
  assert.match(out.text, /rejected/);
  assert.equal(app.ctx.written.length, 0);
  await assert.rejects(app.run(`_aiRunTool("edit_file", { path: "main.asm", old_text: "ldx", new_text: "x" })`), /not found/);
  app.ctx.disk["two.asm"] = "nop\nnop\n";
  await assert.rejects(app.run(`_aiRunTool("edit_file", { path: "two.asm", old_text: "nop", new_text: "rts" })`), /occurs 2 times/);
  await assert.rejects(app.run(`_aiRunTool("write_file", { path: "game.proj", content: "{}" })`), /Project settings/);
  await assert.rejects(app.run(`_aiRunTool("edit_file", { path: "nope.asm", old_text: "a", new_text: "b" })`), /write_file/);
});

test("write_file creates a file and adds it to the open project", async () => {
  const app = load(() => ({}));
  app.run(`_aiConfirmChange = async () => true;
    var _expertProjectDirty = false; var saved = 0; var rendered = 0;
    var _expertProjectData = { _projPath: "/p/game/game.proj", files: [{ type: "file", name: "main.asm", path: "main.asm" }] };
    _expertSaveProject = async () => { saved++; }; _expertRenderProjectTree = () => { rendered++; };`);
  const out = await app.run(`_aiRunTool("write_file", { path: "/p/game/lib/irq.asm", content: "rti\\n" })`);
  assert.match(out, /Created lib\/irq\.asm .*added to the open project/);
  assert.deepEqual(app.ctx.written[0], ["lib/irq.asm", "rti\n"]);
  assert.equal(app.run("_expertProjectData.files[1].path"), "lib/irq.asm");
  assert.equal(app.run("saved"), 1);
});

test("build reports the errors with lines; old screenshots are left out of the request", async () => {
  const app = load(() => ({}));
  app.run(`buildRunPrgForCurrentMode = async () => ({ ok: false, errors: [{ text: "Unknown label foo", sourceLine: 4 }, "bad"] });`);
  const bad = await app.run(`_aiRunTool("build", {})`);
  assert.equal(bad.isError, true);
  assert.match(bad.text, /2 error\(s\):\nUnknown label foo \(line 5\)\nbad/);
  app.run(`buildRunPrgForCurrentMode = async () => ({ ok: true, bytes: [0x01, 0x08, 1, 2, 3, 4] });`);
  assert.equal(await app.run(`_aiRunTool("build", {})`), "Build OK: 4 bytes, $0801-$0804.");

  app.run(`for (let i = 0; i < 3; i++) _ai.messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "s" + i, content: "shot " + i, images: [{ media_type: "image/png", data: "x" }] }] });`);
  const sent = app.run("_aiRequestMessages()");
  assert.equal(sent[0].content[0].images, undefined);
  assert.match(sent[0].content[0].content, /older screenshot/);
  assert.equal(sent[2].content[0].images.length, 1);
  assert.equal(app.run("_ai.messages[0].content[0].images.length"), 1);
});

test("sprites, charsets and bitmaps are encoded as the C64 reads them", () => {
  const app = load(() => ({}));
  assert.equal(app.run(`_aiColor("light blue")`), 14);
  assert.equal(app.run(`_aiColor("Dark_Gray")`), 11);
  assert.equal(app.run(`_aiColor(7)`), 7);
  assert.throws(() => app.run(`_aiColor("pink")`), /Not a C64 colour/);

  const hi = app.run(`_aiSprites({ frames: [{ color: "yellow", rows: ["#.......########", "", ".......................#"] }] })`);
  assert.deepEqual([...hi.bytes.slice(0, 9)], [0x80, 0xFF, 0x00, 0, 0, 0, 0x00, 0x00, 0x01]);
  assert.equal(hi.bytes[63], 7);
  const mc = app.run(`_aiSprites({ multicolor: true, mc1: 2, mc2: 5, frames: [{ color: 1, rows: ["1230"] }, { color: 3, rows: [] }] })`);
  assert.equal(mc.bytes.length, 128);
  assert.equal(mc.bytes[0], 0b01101100);
  assert.equal(mc.bytes[63], 0x81);
  assert.equal(mc.bytes[127], 0x83);
  assert.throws(() => app.run(`_aiSprites({ frames: [{ rows: ["#########################"] }] })`), /25 characters, at most 24/);
  app.ctx.tmp = mc.bytes;
  assert.match(app.run(`_aiDescribeAsset(tmp, "sprites")`), /frame 1: multicolor, colour 1\n123\.{9}/);

  const cs = app.run(`_aiCharset({ chars: [{ code: 1, rows: ["##..##..", "#......#"] }] })`);
  assert.equal(cs.bytes.length, 16);
  assert.deepEqual([...cs.bytes.slice(8, 10)], [0xCC, 0x81]);
  app.ctx.tmp = cs.bytes;
  assert.match(app.run(`_aiDescribeAsset(tmp, "charset")`), /^char 1:\n##\.\.##\.\.\n#\.\.\.\.\.\.#/);

  const koa = app.run(`_aiBitmap({ background: 6, commands: [{ op: "rect", x: 0, y: 0, w: 4, h: 8, color: 1, fill: true }, { op: "pixel", x: 4, y: 0, color: 2 }] })`);
  assert.equal(koa.bytes.length, 10003);
  assert.deepEqual([...koa.bytes.slice(0, 3)], [0x00, 0x60, 0x55]);
  assert.equal(koa.bytes[2 + 8000], 0x10);
  assert.equal(koa.bytes[2 + 8 + 0], 0x40);
  assert.equal(koa.bytes[2 + 8000 + 1], 0x20);
  assert.equal(koa.bytes[10002], 6);
  assert.equal(koa.clashes, 0);
  const clash = app.run(`_aiBitmap({ mode: "hires", commands: [{ op: "pixel", x: 0, y: 0, color: 1 }, { op: "pixel", x: 1, y: 0, color: 2 }, { op: "pixel", x: 2, y: 0, color: 5 }] })`);
  assert.equal(clash.bytes.length, 9002);
  assert.equal(clash.clashes, 1);
  assert.throws(() => app.run(`_aiBitmap({ commands: [{ op: "spray" }] })`), /unknown op/);
});

test("make_sprites writes the file after the preview is approved", async () => {
  const app = load(() => ({}));
  app.run(`_aiConfirmChange = async (c) => { globalThis.asked = c; return true; };`);
  const out = await app.run(`_aiRunTool("make_sprites", { path: "gfx/ship.bin", frames: [{ color: 1, rows: ["#"] }] })`);
  assert.match(out, /^Created gfx\/ship\.bin \(64 bytes\)\. .*sprite pointer = address \/ 64/);
  assert.equal(app.ctx.bins["gfx/ship.bin"][0], 0x80);
  assert.equal(app.run("asked.isNew"), true);
  await assert.rejects(app.run(`_aiRunTool("make_sprites", { path: "ship.asm", frames: [{ rows: [] }] })`), /data extension/);
  assert.match(await app.run(`_aiRunTool("read_asset", { path: "gfx/ship.bin", kind: "sprites" })`), /frame 1: hires, colour 1\n#\.{23}/);
});

test("make_music builds the SID editor's tune and a player that assembles", () => {
  const loadApp = require("./helpers/load-app");
  const { assemble } = require("./mini6502");
  const app = loadApp();
  app.run(fs.readFileSync(path.join(__dirname, "..", "www", "ai-agent.js"), "utf8"));
  assert.equal(app.run(`_aiNote("C#4")`), 49);
  assert.equal(app.run(`_aiNote("Db4")`), 49);
  assert.deepEqual({ ...app.run(`_aiCell("A-3 01 V3F", "x", 2)`) }, { note: 45, inst: 1, fx: "V", fxval: 0x3F });
  assert.deepEqual({ ...app.run(`_aiCell("===", "x", 2)`) }, { note: null, inst: 0, fx: "C", fxval: 0 });
  assert.throws(() => app.run(`_aiCell("C-4 05", "p0", 2)`), /instrument 05 does not exist/);
  app.input = {
    speed: 5, volume: 12,
    instruments: [
      { name: "bass", wave: "saw", attack: 0, decay: 9, sustain: 0, release: 0, filter: { mode: "lp", cutoff: 600, resonance: 10 } },
      { name: "kick", preset: "kick", attack: 0, decay: 8, sustain: 0, release: 0 },
      { name: "chord", wave: "pulse", arpeggio: [0, 4, 7], arpeggio_speed: 2 },
    ],
    patterns: [{ voices: ["C-2 00|...|C-3 00|===", ["C-4 01", "", "", "", "C-4 01"], "C-4 02 F04"] }, { voices: [["G-1 00"]] }],
    song: [0, 0, 1],
  };
  const tune = app.run("_aiTune(input)");
  assert.equal(tune.insts[1].table.length, 5);
  assert.equal(tune.insts[2].tableSpeed, 2);
  assert.equal(tune.patterns[0][0][2].note, 36);
  app.tune = tune;
  const bytes = app.run("_aiWithTune(tune, () => _sidSerialize())");
  assert.deepEqual([...bytes.slice(0, 4)], [0xFD, 3, 2, 5]);
  assert.deepEqual([...bytes.slice(-8)], [3, 0, 0, 1, 0xA6, 12, 0, 12]);
  assert.equal(app.run("_sidInsts"), null);
  const asm = app.run("_aiWithTune(tune, () => _sidExportAsmPlayable())");
  const { labels } = assemble(asm);
  assert.equal(labels.sid_init, 0xC000);
  assert.ok(labels.sid_frame > 0xC000);
  assert.match(app.run("_aiTuneSummary(tune)"), /3 instrument\(s\), 2 pattern\(s\), song of 3 step\(s\), 6 notes, speed 5 frames\/row: 9\.6 s per loop\./);
});

test("make_screen turns text, colours and fills into screen codes + colour RAM", () => {
  const loadApp = require("./helpers/load-app");
  const app = loadApp();
  app.run(fs.readFileSync(path.join(__dirname, "..", "www", "ai-agent.js"), "utf8"));
  const s = app.run(`_aiScreen({ text: ["HELLO {$51}", "", "a@"], colors: ["12"], fills: [{ x: 0, y: 24, w: 40, h: 1, code: 160, color: "red" }], color: 5 })`);
  assert.deepEqual([...s.bytes.slice(0, 7)], [8, 5, 12, 12, 15, 32, 0x51]);
  assert.deepEqual([...s.bytes.slice(80, 82)], [1, 0]);
  assert.deepEqual([...s.bytes.slice(1000, 1003)], [1, 2, 5]);
  assert.equal(s.bytes[24 * 40 + 39], 160);
  assert.equal(s.bytes[1000 + 24 * 40], 2);
  assert.throws(() => app.run(`_aiScreen({ colors: ["1g"] })`), /not a hex colour digit/);
  assert.throws(() => app.run(`_aiScreen({ text: ["x".repeat(41)] })`), /at most 40/);
});

test("make_level writes a Level editor project the LEVEL macro accepts", () => {
  const loadApp = require("./helpers/load-app");
  const app = loadApp();
  app.run(fs.readFileSync(path.join(__dirname, "..", "www", "ai-agent.js"), "utf8"));
  const lv = app.run(`_aiLevel({ layout: "vertical", screens: [{ text: ["TOP"] }, { text: ["BOTTOM"], background: "black" }],
    cells: [0, 1, 0], objects: [{ type: "start", x: 160, y: 590 }, { type: "enemy", x: 10, y: 20, param: 3 }],
    attributes: { solid: [160, 102], hazard: [102] } })`);
  assert.equal(lv.w, 1);
  assert.equal(lv.h, 3);
  assert.equal(lv.labels.LEVEL_DATA, 0x2000);
  assert.ok(lv.labels.LEVEL_ATTR > 0x2000);
  assert.ok(lv.labels.LEVEL_OBJ_X_LO > 0x2000);
  const parsed = app.run("_vaReadBinWithMeta")(lv.bytes);
  assert.equal(parsed.manifest.kind, "lv-level");
  assert.deepEqual([...parsed.manifest.settings.cells], [0, 1, 0]);
  assert.equal(parsed.payload.length, 4000);
  assert.equal(parsed.extras.attr[102], 5);
  assert.throws(() => app.run(`_aiLevel({ layout: "horizontal", screens: new Array(8).fill({}) })`), /at most 7 wide/);
  assert.throws(() => app.run(`_aiLevel({ screens: [{}], objects: [{ type: "start", x: 0, y: 300 }] })`), /outside the level/);
});

test("delete_file removes the file and its project entry; open files and .proj are refused", async () => {
  const app = load(() => ({}));
  app.ctx.deleted = [];
  app.ctx.window.electronAPI.aiFsDelete = async (root, p) => { app.ctx.deleted.push(p); delete app.ctx.disk[p]; return root + "/" + p; };
  app.ctx.disk["lib/old.asm"] = "rts\n";
  app.run(`_aiConfirmChange = async (c) => { lastChange = c; return true; }; var lastChange;
    var _expertProjectDirty = false; var saved = 0;
    var _expertProjectData = { _projPath: "/p/game/game.proj", files: [{ type: "folder", name: "lib", children: [{ type: "file", name: "old.asm", path: "lib/old.asm" }] }] };
    _expertSaveProject = async () => { saved++; }; _expertRenderProjectTree = () => {};`);
  const out = await app.run(`_aiRunTool("delete_file", { path: "lib/old.asm" })`);
  assert.match(out, /Deleted lib\/old\.asm and removed it from the project/);
  assert.deepEqual(app.ctx.deleted, ["lib/old.asm"]);
  assert.equal(app.run("_expertProjectData.files[0].children.length"), 0);
  assert.equal(app.run("lastChange.label"), "aiDeleteFile");
  assert.equal(app.run("lastChange.del"), 1);
  await assert.rejects(app.run(`_aiRunTool("delete_file", { path: "game.proj" })`), /cannot be deleted/);
  await assert.rejects(app.run(`_aiRunTool("delete_file", { path: "nope.asm" })`), /No such file/);
});

test("lint reports VMA errors and peephole hints with their lines", async () => {
  const app = load(() => ({}));
  app.ctx.disk["src/a.asm"] = "lda #1\njsr x\nrts\nx: rts\n";
  app.run(`_vmaTextInput = (text, dir) => ({ text, dir });
    _vmaLiveNow = async (input) => ({ errors: [{ sourceLine: 0, text: "bad" }], lines: [] });
    _vmaLintSeq = () => [];
    _lintAsm = () => [{ srcLine: 1, key: "lintJsrRts", values: {} }];`);
  const out = await app.run(`_aiRunTool("lint", { path: "src/a.asm" })`);
  assert.match(out, /src\/a\.asm: 2 finding\(s\)/);
  assert.match(out, /line 1: error: bad/);
  assert.match(out, /line 2: lintJsrRts\{\}   \| jsr x/);
});

test("new_project picks the template, asks, then creates the project through the template code", async () => {
  const app = load(() => ({}));
  app.run(`var _templateList = [
      { id: "builtin:empty.asm", fileName: "empty.asm", kind: "asm", meta: { name: { en: "Empty" } }, body: "rts\\n" },
      { id: "builtin:game.ub", fileName: "game.ub", kind: "ub", meta: { name: { en: "Game" }, desc: { en: "A game" } }, body: "print 1\\n" }];
    _templateLoadList = async () => {};
    _templateText = (x, k) => x.meta[k]?.en || "";
    _templateTargetPaths = (name, loc, kind) => name ? { name, dir: loc + "/" + name, projPath: loc + "/" + name + "/" + name + ".proj", mainPath: loc + "/" + name + "/main." + (kind === "ub" ? "ub" : "asm") } : null;
    var created = null, asked = null;
    _templateCreateProject = async (tpl, paths, opts) => { created = { tpl, paths }; return true; };
    _aiConfirmChange = async (c) => { asked = c; return true; };`);
  assert.match(await app.run(`_aiRunTool("list_templates", { kind: "ub" })`), /^ub  game\.ub  "Game" — A game$/);
  const out = await app.run(`_aiRunTool("new_project", { name: "shooter", kind: "ub", location: "/work", main: "print 2" })`);
  assert.match(out, /Created and opened the UB project \/work\/shooter/);
  assert.equal(app.run("created.tpl.fileName"), "game.ub");
  assert.equal(app.run("created.tpl.body"), "print 2\n");
  assert.equal(app.run("asked.label"), "aiNewProject");
  await assert.rejects(app.run(`_aiRunTool("new_project", { name: "x", template: "nope" })`), /No vma template "nope"/);
  app.run(`_templateCreateProject = async (tpl, paths, opts) => { opts.onError("exists"); return false; }`);
  await assert.rejects(app.run(`_aiRunTool("new_project", { name: "x", location: "/work" })`), /exists/);
});

test("generate_image converts the generated picture, asks, writes; a missing OpenAI key is explained", async () => {
  const app = load(() => ({}));
  app.ctx.genCalls = [];
  app.ctx.window.electronAPI.aiGenerateImage = async (prompt, quality) => { app.ctx.genCalls.push([prompt, quality]); return { png: "AAAA", model: "gpt-image-1" }; };
  app.run(`_aiImageFromPng = async () => ({ width: 1536, height: 1024 });
    _aiConvertPicture = (img, multi) => { const pix = new Uint8Array(160 * 200).fill(6); pix[0] = 1; const a = _aiBitmapFromPix(pix, multi, 6); a.preview = "data:image/png;base64,QUJD"; return a; };
    var asked; _aiConfirmChange = async (c) => { asked = c; return true; };`);
  const out = await app.run(`_aiRunTool("generate_image", { path: "gfx/title.koa", prompt: "a castle", quality: "low" })`);
  assert.deepEqual(app.ctx.genCalls, [["a castle", "low"]]);
  assert.match(out.text, /Created gfx\/title\.koa \(10003 bytes\) from a gpt-image-1 picture/);
  assert.deepEqual(JSON.parse(JSON.stringify(out.images)), [{ media_type: "image/png", data: "QUJD" }]);
  const koa = app.ctx.bins["gfx/title.koa"];
  assert.equal(koa.length, 10003);
  assert.deepEqual([koa[0], koa[1], koa[10002]], [0x00, 0x60, 6]);
  assert.equal(koa[2] >> 6, 1);
  assert.equal(app.run("asked.text"), "gpt-image-1: a castle");
  app.ctx.window.electronAPI.aiGenerateImage = async () => { throw "noOpenAiKey"; };
  await assert.rejects(app.run(`_aiRunTool("generate_image", { path: "t.koa", prompt: "x" })`), /needs an OpenAI key|uses an OpenAI key/);
  await assert.rejects(app.run(`_aiRunTool("generate_image", { path: "t.png", prompt: "x" })`), /\.koa file/);
});

test("model comboboxes list the fetched models; the validate button checks the typed key", async () => {
  const app = load(() => ({}));
  const opts = app.run(`_aiModelOptions(["m-2", "m-1"], "custom-x", "m-1")`);
  assert.match(opts, /^<option value="">aiModelDefault\{&quot;model&quot;:&quot;m-1&quot;\}<\/option><option value="custom-x" selected>custom-x<\/option><option value="m-2">m-2<\/option>/);
  assert.match(app.run(`_aiModelOptions(null, "", "")`), /^<option value="" selected>aiModelDefaultPlain<\/option>$/);
  app.ctx.listed = [];
  app.ctx.window.electronAPI.aiListModels = async (p, key) => { app.ctx.listed.push([p, key]); if (key === "bad") throw "HTTP 401: invalid x-api-key"; return ["a", "b", "c"]; };
  const el = () => ({ value: "", hidden: true, className: "", textContent: "", disabled: false });
  app.ctx.fs = { parts: { ".ai-key-status": el(), ".ai-key-check": el(), ".ai-key": el() }, querySelector(q) { return this.parts[q]; } };
  app.ctx.document.querySelector = () => null;
  app.run(`_ai.settings = { hasKey: { anthropic: true } }`);
  app.ctx.fs.parts[".ai-key"].value = "bad";
  await app.run(`_aiCheckKey(fs, "anthropic")`);
  assert.equal(app.ctx.fs.parts[".ai-key-status"].className, "ai-key-status ai-key-status--bad");
  assert.match(app.ctx.fs.parts[".ai-key-status"].textContent, /aiKeyInvalid.*401/);
  app.ctx.fs.parts[".ai-key"].value = "";
  await app.run(`_aiCheckKey(fs, "anthropic")`);
  assert.equal(app.ctx.fs.parts[".ai-key-status"].textContent, 'aiKeyValid{"n":3}');
  assert.deepEqual(app.ctx.listed, [["anthropic", "bad"], ["anthropic", ""]]);
  assert.deepEqual([...app.run(`_ai.models.anthropic`)], ["a", "b", "c"]);
});

test("the token counter shows totals, context and a per-prompt line", () => {
  const app = load(() => ({}));
  const head = { textContent: "", attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  const appended = [];
  app.ctx.document.getElementById = (id) => (id === "ai-usage" ? head : null);
  app.ctx.document.createElement = () => ({ className: "", textContent: "" });
  app.run(`_aiAppend = (el) => { appendedEls.push(el); return el; }; var appendedEls = [];`);
  app.run(`_ai.usage = { input: 1200, output: 300, cacheRead: 40000, cacheWrite: 800, context: 15000 }; _aiRenderUsage();`);
  assert.equal(head.textContent, 'aiUsage{"input":"42.0k","output":"300"} · aiUsageContext{"n":"15.0k"}');
  assert.match(head.attrs["aria-label"], /aiUsageIn\{"n":"42[,. ]000"\}\naiUsageCacheRead\{"n":"40[,. ]000"\}/);
  app.run(`_aiRunUsageLine({ input: 100, output: 50, cacheRead: 900, cacheWrite: 0, steps: 2 })`);
  assert.equal(app.run("appendedEls[0].textContent"), 'aiTurnUsage{"input":"1.0k","output":"50","steps":2} · aiUsageCache{"cached":"900"}');
  app.run(`_aiRunUsageLine({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, steps: 1 })`);
  assert.equal(app.run("appendedEls.length"), 1);
  void appended;
});

test("a cut-off answer is continued automatically, up to the setting", async () => {
  let n = 0;
  const app = load(() => ({ ok: true, provider: "deepseek", stopReason: ++n < 3 ? "max_tokens" : "end_turn", usage: {}, content: [{ type: "text", text: "part " + n }], raw: {} }));
  app.ctx.document.getElementById = (id) => (id === "ai-input" ? { value: "write a lot", focus() {} } : null);
  app.run(`_aiNotice = (text) => { notices.push(text); }; var notices = [];`);
  await app.run(`_aiSend()`);
  assert.equal(n, 3);
  const msgs = app.run("_ai.messages");
  assert.equal(msgs.filter((m) => m.role === "user" && m.content.length === 1 && /cut off/.test(m.content[0].text)).length, 2);
  assert.match(app.run("notices.join('|')"), /aiContinuing\{"n":1,"max":3\}\|aiContinuing\{"n":2,"max":3\}/);
  n = 0;
  app.run(`_ai.settings.autoContinue = 0; notices.length = 0;`);
  app.ctx.document.getElementById = (id) => (id === "ai-input" ? { value: "again", focus() {} } : null);
  await app.run(`_aiSend()`);
  assert.equal(n, 1);
  assert.match(app.run("notices.join('|')"), /aiMaxTokens/);
});

test("each chat is saved with its own tokens; a new chat keeps the old one in the history", async () => {
  const app = load(() => ({ ok: true, provider: "anthropic", stopReason: "end_turn", usage: { input: 10, output: 5 }, content: [{ type: "text", text: "hi" }], raw: {} }));
  const files = {};
  Object.assign(app.ctx.window.electronAPI, {
    aiChatSave: async (id, chat) => { files[id] = JSON.parse(JSON.stringify(chat)); },
    aiChatLoad: async (id) => files[id],
    aiChatList: async () => Object.entries(files).map(([id, c]) => ({ id, title: c.title, updated: c.updated, count: c.messages.length, usage: c.usage })),
    aiChatDelete: async (id) => { delete files[id]; },
  });
  app.ctx.document.getElementById = (id) => (id === "ai-input" ? { value: "draw a sprite", focus() {} } : null);
  await app.run(`_aiSend()`);
  await app.run(`_aiChatPersist()`);
  const first = app.run("_ai.chatId");
  assert.ok(first);
  assert.equal(files[first].title, "draw a sprite");
  assert.equal(files[first].usage.output, 5);
  await app.run(`_aiNewChat()`);
  assert.equal(app.run("_ai.chatId"), "");
  assert.equal(app.run("_ai.usage.output"), 0);
  assert.ok(files[first]);
  await app.run(`_aiOpenChat(${JSON.stringify(first)})`);
  assert.equal(app.run("_ai.chatId"), first);
  assert.equal(app.run("_ai.usage.output"), 5);
  assert.equal(app.run("_ai.messages.length"), files[first].messages.length);
});

test("lint: UltimateBasic compile errors + hints, C through the Oscar64 compiler", async () => {
  const app = load(() => ({}));
  app.ctx.disk["main.ub"] = "var x = 0\nprint y\n";
  app.ctx.disk["src/main.c"] = "int main(void)\n{\n  foo();\n}\n";
  app.ctx.disk["src/x.h"] = "int x;\n";
  app.ctx.window.electronAPI.compileUltimateBasic = async (text, p) => ({ ok: false, errors: ["line 2: undeclared variable 'y'"] });
  app.ctx.window.electronAPI.buildOscar64Prg = async (payload) => {
    app.ctx.oscPayload = payload;
    return { ok: false, sourceFile: "/tmp/va-osc/main.c", diagnostics: [
      { file: "/tmp/va-osc/main.c", line: 3, column: 3, level: "error", code: 3001, message: "Unknown identifier 'foo'" },
      { file: "/p/src/lib.h", line: 7, column: 1, level: "warning", code: 2000, message: "Unused" }] };
  };
  app.run(`_ubLint = (text, res) => [{ srcLine: 0, key: "ubLintUnused", values: { name: "x" } }]; var _ubExplicit = false;`);
  const ub = await app.run(`_aiRunTool("lint", { path: "main.ub" })`);
  assert.match(ub, /2 finding\(s\)/);
  assert.match(ub, /error: line 2: undeclared variable 'y'/);
  assert.match(ub, /line 1: ubLintUnused/);
  const c = await app.run(`_aiRunTool("lint", { path: "src/main.c" })`);
  assert.match(c, /line 3: error 3001: Unknown identifier 'foo'   \| foo\(\);/);
  assert.match(c, /src\/lib\.h\(7\): warning 2000: Unused/);
  assert.equal(app.ctx.oscPayload.source, app.ctx.disk["src/main.c"]);
  assert.ok(app.ctx.oscPayload.includeDirs[0].endsWith("/src"));
  assert.match(await app.run(`_aiRunTool("lint", { path: "src/x.h" })`), /through the \.c files/);
});

test("the system prompt says programs go into files and carries the UB / C essentials; no project → new_project", () => {
  const app = load(() => ({}));
  const sys = app.run("_aiSystemPrompt()");
  assert.match(sys, /Programs go into files/);
  assert.match(sys, /FIRST tool call is new_project/);
  assert.match(sys, /irq_exit/);
  assert.match(sys, /joy_poll\(0\)/);
  app.run(`_aiOpenProject = () => null`);
  assert.match(app.run("_aiContextLine()"), /project: none open/);
});

test("VA adds knowledge base matches to each request; a stub-only build is flagged", async () => {
  const app = load(() => ({ ok: true, provider: "deepseek", stopReason: "end_turn", usage: {}, content: [{ type: "text", text: "ok" }], raw: {} }));
  app.ctx.kbQueries = [];
  app.ctx.window.electronAPI.aiKbSearch = async (q, n) => { app.ctx.kbQueries.push(q); return [{ path: "languages/ultimatebasic/MANUAL.md", line: 1258, title: "Ultimate Basic", snippet: "### Sprites\nsprite 0, x, y" }]; };
  app.run(`_aiOpenProject = () => ({ path: "/p/game.proj", kind: "ub" })`);
  app.ctx.document.getElementById = (id) => (id === "ai-input" ? { value: "move a sprite", focus() {} } : null);
  await app.run(`_aiSend()`);
  assert.match(app.ctx.kbQueries[0], /^ultimatebasic move a sprite/);
  const first = app.run("JSON.stringify(_ai.messages[0].content)");
  assert.match(first, /languages\/ultimatebasic\/MANUAL\.md:1258/);
  assert.match(first, /the language manual is languages\/ultimatebasic\/MANUAL\.md/);
  // the user's message comes before VA's additions, and the noise is filtered
  const blocks = app.run("_ai.messages[0].content");
  assert.equal(blocks.findIndex((b) => !b.context), 1);
  app.ctx.window.electronAPI.aiKbSearch = async () => [
    { path: "languages/vma/VMA-Manual.md", line: 1, score: 200, title: "VMA", snippet: "x" },
    { path: "sources/codebase64/pages/magazines__chacking10.txt", line: 2, score: 190, title: "C=Hacking", snippet: "y" },
    { path: "sources/x.txt", line: 3, score: 40, title: "weak", snippet: "z" },
  ];
  const hint = await app.run(`_aiKbHints("pages")`);
  assert.match(hint, /VMA-Manual\.md:1/);
  assert.doesNotMatch(hint, /magazines__|x\.txt/);
  assert.match(app.run(`_aiPrgSummary({ bytes: [1, 8, 11, 8, 10, 0, 158, 50, 48, 54, 49, 0, 0, 0] })`), /only the BASIC SYS stub/);
});

test("the open project is the live one: a project remembered for the next launch does not count", () => {
  const app = load(() => ({}));
  assert.equal(app.run("_aiOpenProject().path"), "/p/game/game.proj");
  app.run("_expertProjectData = null");
  assert.equal(app.run("_aiOpenProject()"), null);
  assert.match(app.run("_aiContextLine()"), /project: none open/);
});

test("each chat message carries a copy button with its raw text", () => {
  const app = load(() => ({}));
  const made = [];
  app.ctx.document.createElement = (tag) => {
    const el = { tag, className: "", children: [], attrs: {}, appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; }, textContent: "" };
    made.push(el);
    return el;
  };
  const user = app.run(`_aiUserBubble("make a **game**")`);
  assert.equal(user._aiCopyText, "make a **game**");
  assert.equal(user.children.at(-1).className, "ai-msg-copy");
  assert.equal(user.children.at(-1).attrs["aria-label"], "aiCopyMessage");
  const bot = app.run(`_aiAssistantEl([{ type: "text", text: "Line 1" }, { type: "tool_use", id: "x" }, { type: "text", text: "\`\`\`asm\\nrts\\n\`\`\`" }])`);
  assert.equal(bot._aiCopyText, "Line 1\n\n```asm\nrts\n```");
  const empty = app.run(`_aiAssistantEl([{ type: "tool_use", id: "x" }])`);
  assert.equal(empty.children.length, 0);
});

test("the system prompt carries the VMA essentials and its pitfalls", () => {
  const app = load(() => ({}));
  const sys = app.run("_aiSystemPrompt()");
  assert.match(sys, /VMA \(\.asm, VA's own assembler\) — essentials/);
  assert.match(sys, /\.text col, row, "HELLO"` is CODE/);
  assert.match(sys, /starts at \$080D/);
  assert.match(sys, /\.sprite_init 0, 7, \$80/);
  assert.ok(sys.length < 20000, `system prompt is ${sys.length} chars`);
});

test("the VMA essentials explain how to store text as data", () => {
  const sys = load(() => ({})).run("_aiSystemPrompt()");
  assert.match(sys, /\.encoding "screencode_upper"/);
  assert.match(sys, /never put strings in `\.byte`/);
});

test("a message sent while the agent works goes to the model with the next step", async () => {
  let n = 0, app;
  app = load((req) => {
    n++;
    if (n === 1) {
      // the user writes during the first turn
      app.ctx.document.getElementById = (id) => (id === "ai-input" ? input : null);
      input.value = "use red";
      app.run("_aiSend()");
      return { ok: true, provider: "deepseek", stopReason: "end_turn", usage: {}, content: [{ type: "text", text: "done" }], raw: {} };
    }
    return { ok: true, provider: "deepseek", stopReason: "end_turn", usage: {}, content: [{ type: "text", text: "red it is" }], raw: {} };
  });
  const input = { value: "draw a box", focus() {} };
  app.ctx.document.getElementById = (id) => (id === "ai-input" ? input : null);
  await app.run("_aiSend()");
  assert.equal(n, 2);
  const msgs = app.run("_ai.messages");
  const last = msgs.filter((m) => m.role === "user").at(-1);
  assert.match(last.content.at(-1).text, /while you were working:\]\nuse red$/);
  assert.equal(app.run("_ai.queue.length"), 0);
  assert.equal(input.value, "");
});

test("the agent can close the built-in C64 when it no longer needs it", async () => {
  const app = load(() => ({}));
  let open = true, closed = 0;
  app.ctx.document.getElementById = (id) => (id === "vice-dialog" ? { get open() { return open; } } : null);
  app.run("var _w64Close;");
  app.ctx._w64Close = () => { closed++; open = false; };
  assert.match(await app.run(`_aiRunTool("close_c64", {})`), /Closed/);
  assert.equal(closed, 1);
  assert.match(await app.run(`_aiRunTool("close_c64", {})`), /not open/);
  assert.match(app.run("_aiSystemPrompt()"), /close it with close_c64/);
  assert.ok(app.run("_AI_TOOLS.some((t) => t.name === 'close_c64')"));
});

test("the user's skills: listed in the system prompt, read with read_skill, for every provider", async () => {
  const app = load((req, n) => n === 1
    ? { ok: true, provider: "anthropic", raw: [], content: [{ type: "tool_use", id: "s1", name: "read_skill", input: { name: "raster" } }], stopReason: "tool_use", usage: {} }
    : { ok: true, provider: "anthropic", raw: [], content: [{ type: "text", text: "done" }], stopReason: "end_turn", usage: {} });
  assert.ok(!app.run("_aiTools().some((t) => t.name === 'read_skill')"));
  const read = [];
  app.ctx.window.electronAPI.aiSkillsList = async () => [{ name: "raster", description: "My raster\nstyle.", dir: "/s/raster" }];
  app.ctx.window.electronAPI.aiSkillRead = async (...a) => { read.push(a); return { path: "SKILL.md", from: 1, to: 1, total: 1, text: "1\tASL $D019", files: ["notes.md"] }; };
  app.run('_ai.messages = [{ role: "user", content: [{ type: "text", text: "a raster bar" }] }]');
  await app.run("_aiRun()");
  assert.match(app.calls[0].system, /# Skills[\s\S]*- raster: My raster style\./);
  assert.ok(app.calls[0].tools.some((t) => t.name === "read_skill"));
  assert.deepEqual(read, [["raster", "", 1, 400]]);
  const result = JSON.stringify(app.calls[1].messages.at(-1));
  assert.match(result, /ASL \$D019/);
  assert.match(result, /notes\.md/);
});
