// The "Sprite colours per frame" sample: sprite-colors.bin carries every frame's colour in the 64th
// byte of the sprite (as the Sprite Editor saves it); the program shows each frame with its colour.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compileText, loadPrg, vmaTest } = require("./helpers/vma-cli");
const { cpu } = require("./mini6502");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\r\n/g, "\n");
const bin = fs.readFileSync(path.join(__dirname, "..", "samples", "sprite-colors.bin"));

test("sprite-colors.bin: 8 hi-res frames, the colour in the 64th byte", () => {
  assert.equal(bin.length, 8 * 64);
  const cols = [...Array(8)].map((_, f) => bin[f * 64 + 63]);
  assert.equal(new Set(cols).size, 8, "every frame has its own colour");
  assert.ok(cols.every((c) => c < 16), "no multicolor flag");
});

vmaTest("every sprite gets the pointer of its frame and that frame's colour", () => {
  const r = compileText(read("samples/sprite-colors-demo.asm"), { basicStub: true, files: { "sprite-colors.bin": Uint8Array.from(bin) } });
  assert.ok(r.ok, JSON.stringify(r.errors));
  const { mem, load } = loadPrg(r.bytes);
  const m = Array.from(mem);
  m[0xE544] = 0x60;                                     // clear screen: RTS
  let raster = 0;
  const bus = new Proxy(m, { get(t, k) { if (Number(k) === 0xD012) return (raster = (raster + 1) & 0xFF); return t[k]; } });
  const c = cpu(bus);
  c.pc = r.sysAddress ?? load;
  const seen = new Set();
  for (let i = 0; i < 400000; i++) {
    c.step();
    if (i % 5000 === 0) seen.add(m[0x07F8]);
  }
  assert.equal(m[0xD015], 0xFF);
  assert.equal(m[0xD01C] || 0, 0, "hi-res frames: no multicolor");
  for (let s = 0; s < 8; s++) {
    const frame = m[0x07F8 + s] - 0x2000 / 64;
    assert.ok(frame >= 0 && frame < 8, `sprite ${s} points into the data`);
    assert.equal(m[0xD027 + s], bin[frame * 64 + 63], `sprite ${s} has the colour of frame ${frame}`);
  }
  assert.ok(seen.size > 2, "the animation steps");
});

test("the sample is in the menu with the text of the .asm", () => {
  assert.equal(JSON.parse(read("samples/sprite-colors-demo.vas")).expertText, read("samples/sprite-colors-demo.asm"));
  const html = read("www/index.html");
  const src = read("www/app.js");
  const options = [...html.slice(html.indexOf('id="sample-select"')).split("</select>")[0].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(options.indexOf("sprite-colors-demo"), 40);
  assert.match(src, /sampleOptions\[40\]\.textContent = t\("sampleSpriteColorsDemo"\)/);
  assert.match(src, /sampleSelect\.value === "sprite-colors-demo"/);
  assert.match(src, /"sampleCatSprites", \[[^\]]*"sprite-colors-demo"/);
  assert.equal(read("www/i18n.js").split('"sampleSpriteColorsDemo":').length - 1, 7);
});
