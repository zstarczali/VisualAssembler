// The Windows MSI (WiX light.exe) rejects file names outside code page 1252 (LGHT0311),
// so every file bundled as a Tauri resource must have such a name.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const CP1252 = /^[\x20-\x7e -ÿŒœŠšŸŽžƒˆ˜–—‘-‚“-„†-•…‰‹›€™]*$/;

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!CP1252.test(e.name)) out.push(path.relative(root, path.join(dir, e.name)));
    if (e.isDirectory()) walk(path.join(dir, e.name), out);
  }
  return out;
}

test("bundled resource file names fit code page 1252 (Windows MSI)", () => {
  const conf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const bad = [];
  for (const src of Object.keys(conf.bundle.resources)) {
    const dir = path.resolve(root, "src-tauri", src.replace(/\*$/, ""));
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk(dir, bad);
  }
  assert.deepStrictEqual(bad, []);
});
