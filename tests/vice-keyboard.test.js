// Keyboard of the built-in C64: no SHIFT stays down in the emulated matrix.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const dir = path.join(__dirname, "..", "www", "vice");
const hasModule = ["vice.js", "vice.wasm", "vice.data"].every((f) => fs.existsSync(path.join(dir, f)));

test("keys are released as they were pressed, SHIFT never sticks", { skip: !hasModule }, () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, "helpers", "vice-keyboard-check.mjs")], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  assert.match(r.stdout, /vice keyboard: ok/);
});
