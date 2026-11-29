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
