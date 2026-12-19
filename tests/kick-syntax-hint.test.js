// A failed VMA / ACME build of a KickAssembler source suggests R65 mode (_looksLikeKickSyntax,
// _kickSyntaxHintNeeded, showCompileErrorDialog, i18n kickSyntaxHint).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const appSrc = fs.readFileSync(path.join(root, "www/app.js"), "utf8");

function loadDetector() {
  const a = appSrc.indexOf("const _KICK_SYNTAX_RES");
  const b = appSrc.indexOf("function _kickSyntaxHintNeeded");
  assert.ok(a >= 0 && b > a, "detector found in app.js");
  return new Function(appSrc.slice(a, b) + "\nreturn _looksLikeKickSyntax;")();
}

function sourcesIn(dir, re) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (re.test(p)) out.push(p);
    }
  })(dir);
  return out;
}

test("Kick sources are recognised", () => {
  const looksKick = loadDetector();
  const files = sourcesIn(path.join(root, "tests/fixtures"), /kick.*\.(asm|s)$/i);
  assert.ok(files.length > 0);
  for (const f of files) assert.ok(looksKick(fs.readFileSync(f, "utf8")), path.relative(root, f));
  assert.ok(looksKick("loop:\n  dex\n  bne !-\n"));
  assert.ok(looksKick("!:\n  inc $d020\n  jmp !-\n"));
  assert.ok(looksKick("BasicUpstart2(start)\n"));
  assert.ok(looksKick(".for (var i=0; i<8; i++) {\n  sta $0400+i\n}\n"));
});

test("VMA and ACME sources are not taken for Kick", () => {
  const looksKick = loadDetector();
  const kickSamples = new Set(["exo-decrunch-src.asm", "hires.asm"]);
  const files = [...sourcesIn(path.join(root, "templates"), /\.(asm|s)$/i),
    ...fs.readdirSync(path.join(root, "samples")).filter(f => /\.(asm|s)$/i.test(f) && !kickSamples.has(f))
      .map(f => path.join(root, "samples", f))];
  for (const f of files) assert.ok(!looksKick(fs.readFileSync(f, "utf8")), path.relative(root, f));
  // VMA reads these too
  assert.ok(!looksKick(".macro border(c) {\n    lda #{c}\n    sta $d020\n}\n"));
  assert.ok(!looksKick(".pc = $1000\n.for X, $12, for0\n.while A != #$00\n"));
  // the golden corpus is VMA source
  const golden = fs.readFileSync(path.join(root, "tests/vma-golden/cases.js"), "utf8");
  for (const m of golden.matchAll(/`([\s\S]*?)`/g)) assert.ok(!looksKick(m[1]), m[1].slice(0, 60));
});

test("the hint text exists in all 7 languages", () => {
  const i18n = fs.readFileSync(path.join(root, "www/i18n.js"), "utf8");
  assert.strictEqual((i18n.match(/"kickSyntaxHint":/g) || []).length, 7);
});
