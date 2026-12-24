// Open recent: the source files list (c64va-recent-files) beside the projects, and the Disk Editor's
// recent disk images (c64va-d64-recent).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "..", "www", "app.js"), "utf8").replace(/\r\n/g, "\n");
function fn(name) {
  const start = appJs.indexOf(`function ${name}(`);
  assert.ok(start > 0, `Missing function ${name}`);
  let depth = 0, seen = false;
  for (let i = start; i < appJs.length; i++) {
    if (appJs[i] === "{") { depth++; seen = true; }
    else if (appJs[i] === "}" && seen && --depth === 0) return appJs.slice(start, i + 1);
  }
  throw new Error(name);
}
const constLine = (name) => appJs.match(new RegExp(`const ${name} = [^\\n]*`))[0];

function load() {
  const store = {};
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  return new Function("localStorage", `
    ${constLine("_STUDIO_RECENT_FILES")}
    ${constLine("_D64_RECENT")}
    ${["_normFilePath", "_studioEditorOf", "_studioRecentFiles", "_studioRememberFile", "_studioForgetFile", "_d64EdRecent", "_d64EdRemember"].map(fn).join("\n")}
    return { _studioRecentFiles, _studioRememberFile, _studioForgetFile, _d64EdRecent, _d64EdRemember };
  `)(localStorage);
}

test("source files: newest first, no duplicates, only source files, forget", () => {
  const r = load();
  r._studioRememberFile("/p/main.asm");
  r._studioRememberFile("/p/game.ub");
  r._studioRememberFile("/p/sprite.bin");
  r._studioRememberFile("/p/main.c");
  r._studioRememberFile("/p/main.asm");
  assert.deepEqual(r._studioRecentFiles().map((f) => [f.name, f.kind]), [["main.asm", "asm"], ["main.c", "c"], ["game.ub", "ub"]]);
  r._studioForgetFile("/p/main.c");
  assert.deepEqual(r._studioRecentFiles().map((f) => f.name), ["main.asm", "game.ub"]);
  for (let i = 0; i < 20; i++) r._studioRememberFile(`/p/f${i}.asm`);
  assert.equal(r._studioRecentFiles().length, 12);
});

test("disk images: newest first, at most 10, a missing one is forgotten", () => {
  const r = load();
  r._d64EdRemember("/d/a.d64");
  r._d64EdRemember("/d/b.d81");
  r._d64EdRemember("/d/a.d64");
  assert.deepEqual(r._d64EdRecent(), ["/d/a.d64", "/d/b.d81"]);
  r._d64EdRemember("/d/b.d81", true);
  assert.deepEqual(r._d64EdRecent(), ["/d/a.d64"]);
  for (let i = 0; i < 15; i++) r._d64EdRemember(`/d/${i}.d71`);
  assert.equal(r._d64EdRecent().length, 10);
});

test("the common Open sends every file to the editor of its language", async () => {
  const calls = [];
  const log = (name, ret = true) => (...a) => { calls.push([name, ...a]); return ret; };
  const files = {
    "/p/block.vas": JSON.stringify({ app: "c64-visual-assembler", program: [] }),
    "/p/other.json": "{}",
  };
  const env = {
    window: { electronAPI: {
      oscarChooseFile: async (dir, save, name, kind) => { calls.push(["pick", dir, kind]); return { path: env.next }; },
      readTextFile: async (p) => ({ ok: true, content: files[p] || "" }),
    } },
    _studioOpenProject: log("project"), _studioOpenForeign: log("source"),
    _studioOpenAsset: log("asset"), _studioOpenText: log("text"),
    _studioRememberFile: log("remember"), setUltimateBasicMode: log("ub"),
    showViceToast: log("toast"), t: (k) => k,
    _getActiveTab: () => ({ filePath: "/p/main.asm" }),
  };
  const names = Object.keys(env);
  const open = new Function(...names, `
    const ubWorkingFolder = "", ultimateBasicMode = false;
    ${["_studioEditorOf", "_studioAssetEditor"].map(fn).join("\n")}
    ${["_studioOpenPath", "_studioOpenFile"].map((n) => "async " + fn(n)).join("\n")}
    return _studioOpenFile;
  `)(...names.map((n) => env[n]));
  const run = async (p) => { calls.length = 0; env.next = p; const ok = await open(); return [ok, calls[1][0]]; };
  assert.deepEqual(await run("/p/game.ub"), [true, "source"]);
  assert.deepEqual(calls[0], ["pick", "/p", "any"]);
  assert.deepEqual(await run("/p/a.asm"), [true, "source"]);
  assert.deepEqual(await run("/p/a.c"), [true, "source"]);
  assert.deepEqual(await run("/p/a.proj"), [true, "project"]);
  assert.deepEqual(await run("/p/block.vas"), [true, "project"]);
  assert.deepEqual(await run("/p/pic.koa"), [true, "asset"]);
  assert.deepEqual(await run("/p/read.txt"), [true, "text"]);
  assert.deepEqual(await run("/p/other.json"), [false, "toast"]);
});
