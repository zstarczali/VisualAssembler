const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compileText, labelOf, vmaTest } = require("./helpers/vma-cli");
const { cpu } = require("./mini6502");
const { ultimate } = require("./helpers/ultimate-sim");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const NAME = "ultimate-raster-sprites-demo";

test("raster sprites: the menu sample has the text of the .asm, 8 MHz through the VA macro", () => {
  const json = JSON.parse(read(`samples/${NAME}.vas`));
  assert.equal(json.useExpertTextProgram, true);
  assert.equal(json.expertText, read(`samples/${NAME}.asm`));
  assert.match(json.expertText, /^\.turbo_set 5, 1\n\.turbo_check\n    LBEQ no_turbo$/m);
});

test("raster sprites: in the menu, its category and the translations", () => {
  const html = read("www/index.html");
  const app = read("www/app.js");
  const options = [...html.slice(html.indexOf('id="sample-select"')).split("</select>")[0].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  // applyTranslations names the options by position
  assert.equal(options.indexOf(NAME), 42);
  assert.match(app, /sampleOptions\[42\]\.textContent = t\("sampleUltimateRasterSpritesDemo"\)/);
  assert.match(app, /sampleSelect\.value === "ultimate-raster-sprites-demo"/);
  assert.match(app, /"sampleCatHardware", \[[^\]]*"ultimate-raster-sprites-demo"/);
  assert.equal(read("www/i18n.js").match(/"sampleUltimateRasterSpritesDemo":/g).length, 7);
});

// Init in the 6502 model as an Ultimate with the turbo (tests/helpers/ultimate-sim.js), then one IRQ:
// the IRQ writes each ball's 4 color ramps, line by line, into its own registers.
vmaTest("raster sprites: 2 sprites per ball, 4 colors written on each of its lines", () => {
  const r = compileText(read(`samples/${NAME}.asm`), { baseDir: path.join(root, "samples") });
  if (!r.ok) throw new Error(r.error);
  const L = (n) => labelOf(r, n);
  const bytes = Array.from(r.bytes);
  const ram = new Uint8Array(0x10000);
  ram.set(bytes.slice(2), bytes[0] | (bytes[1] << 8));
  ram[0xE544] = 0x60;
  ram[0xEA81] = 0x60;
  let irqLine = -1;
  const writes = [];
  const machine = ultimate(ram, {
    onWrite: (a, v) => {
      if (a === 0xD012) { irqLine = v; return true; }
      if (a >= 0xD025 && a <= 0xD02E) writes.push([a, v]);
      return false;
    },
  });
  const c = cpu(machine.mem);
  assert.throws(() => c.call(0x080D, 300000), /did not return/);
  assert.equal(ram[0xD01C], 0xAA, "bodies 1, 3, 5, 7 multicolor, outlines 0, 2, 4, 6 hires in front");
  assert.equal(ram[0xD017], 0xFF);
  assert.equal(ram[0xD01D], 0xFF);
  assert.equal(ram[0xD015], 0xFF);
  for (let k = 0; k < 4; k++) {
    assert.equal(ram[0x07F8 + 2 * k], 0x80);
    assert.equal(ram[0x07F9 + 2 * k], 0x81);
  }
  assert.equal(irqLine, ram[L("ytop")] - 4, "the IRQ a few lines above the first ball");

  writes.length = 0;
  machine.reset();
  c.sp = 0xFF;
  c.call(L("irq"), 200000);
  const LINES = 43;
  const all = new Set();
  for (let k = 0; k < 4; k++) {
    const mine = writes.slice(k * 4 * LINES, (k + 1) * 4 * LINES);
    const table = (n) => Array.from(ram.subarray(L(`col${k}_${n}`), L(`col${k}_${n}`) + LINES));
    const reg = (a) => mine.filter((w) => w[0] === a).map((w) => w[1]);
    assert.deepEqual(reg(0xD027 + 2 * k), table("ov"), `ball ${k} outline`);
    assert.deepEqual(reg(0xD028 + 2 * k), table("mc"), `ball ${k} body`);
    assert.deepEqual(reg(0xD025), table("m1"), `ball ${k} shadow`);
    assert.deepEqual(reg(0xD026), table("m2"), `ball ${k} highlight`);
    const colors = new Set([...table("ov"), ...table("mc"), ...table("m1"), ...table("m2")]);
    assert.ok(colors.size >= 6, `ball ${k}: ${colors.size} colors`);
    colors.forEach((v) => all.add(v));
  }
  assert.ok(all.size >= 14, `${all.size} colors on the screen`);
});

vmaTest("raster sprites: without the turbo registers it only says what to turn on", () => {
  const r = compileText(read(`samples/${NAME}.asm`), { baseDir: path.join(root, "samples") });
  if (!r.ok) throw new Error(r.error);
  const bytes = Array.from(r.bytes);
  const ram = new Uint8Array(0x10000);
  ram.set(bytes.slice(2), bytes[0] | (bytes[1] << 8));
  ram[0xE544] = 0x60;
  assert.throws(() => cpu(ultimate(ram, { registers: false }).mem).call(0x080D, 300000), /did not return/);
  const text = String.fromCharCode(...ram.slice(0x0400 + 8 * 40 + 5, 0x0400 + 8 * 40 + 35).map((b) => (b >= 1 && b <= 26 ? b + 64 : b)));
  assert.equal(text, "THIS DEMO NEEDS A C64 ULTIMATE");
  assert.equal(ram[0xD015], 0, "no sprites");
});
