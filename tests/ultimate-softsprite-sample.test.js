const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compileText, labelOf, vmaTest } = require("./helpers/vma-cli");
const { cpu } = require("./mini6502");
const { ultimate } = require("./helpers/ultimate-sim");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const NAME = "ultimate-softsprite-demo";

// The 6502 model as an Ultimate (tests/helpers/ultimate-sim.js). turbo: false = no turbo registers
// ($D031 reads $FF); slow: registers, but the speed never comes.
const machine = (ram, { turbo = true, slow = false, extra = {} } = {}) =>
  ultimate(ram, { registers: turbo, turbo: !slow, extra }).mem;
const screenText = (ram, col, row, len) => String.fromCharCode(...ram.slice(0x0400 + row * 40 + col, 0x0400 + row * 40 + col + len).map((b) => (b >= 1 && b <= 26 ? b + 64 : b)));
const build = () => {
  const r = compileText(read(`samples/${NAME}.asm`), { baseDir: path.join(root, "samples") });
  if (!r.ok) throw new Error(r.error);
  const ram = new Uint8Array(0x10000);
  const bytes = Array.from(r.bytes);
  ram.set(bytes.slice(2), bytes[0] | (bytes[1] << 8));
  ram[0xE544] = 0x60;
  ram.set([0xA9, 0x00, 0x60], 0xFFE4);
  return { r, ram };
};

vmaTest("software sprites: without the turbo registers it only says what to turn on", () => {
  const { ram } = build();
  assert.throws(() => cpu(machine(ram, { turbo: false })).call(0x080D, 300000), /did not return/);
  assert.equal(screenText(ram, 5, 8, 30), "THIS DEMO NEEDS A C64 ULTIMATE");
  assert.notEqual(ram[0xD011], 0x3B, "no bitmap");
});

vmaTest("software sprites: turbo registers but no speed for 5 s: it says so and stops", () => {
  const { ram } = build();
  assert.throws(() => cpu(machine(ram, { slow: true })).call(0x080D, 3000000), /did not return/);
  assert.equal(screenText(ram, 5, 8, 30), "THIS DEMO NEEDS A C64 ULTIMATE");
  assert.equal(screenText(ram, 2, 17, 36), "(OR THE TURBO DID NOT START IN 5 S.)");
  assert.notEqual(ram[0xD011], 0x3B, "no bitmap");
});

test("software sprites: the menu sample has the text of the .asm", () => {
  const json = JSON.parse(read(`samples/${NAME}.vas`));
  assert.equal(json.useExpertTextProgram, true);
  assert.equal(json.expertText, read(`samples/${NAME}.asm`));
  // 40 MHz on the Ultimate through the VA macro: speed index 13, badline timing off
  assert.match(json.expertText, /^\.turbo_set 13, 1\n\.turbo_check\n    LBEQ no_turbo$/m);
});

test("software sprites: in the menu, its category and the translations", () => {
  const html = read("www/index.html");
  const app = read("www/app.js");
  const i18n = read("www/i18n.js");
  const options = [...html.slice(html.indexOf('id="sample-select"')).split("</select>")[0].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  // applyTranslations names the options by position
  assert.equal(options.indexOf(NAME), 41);
  assert.match(app, /sampleOptions\[41\]\.textContent = t\("sampleUltimateSoftSpriteDemo"\)/);
  assert.match(app, /sampleSelect\.value === "ultimate-softsprite-demo"/);
  assert.match(app, /"sampleCatHardware", \[[^\]]*"ultimate-softsprite-demo"/);
  assert.equal(i18n.match(/"sampleUltimateSoftSpriteDemo":/g).length, 7);
});

// On the Ultimate: 100 balls. The model has no raster IRQ, so the main loop draws one frame into
// the back buffer (bank 2, bitmap $A000) and waits for the flip.
vmaTest("software sprites: one frame of 100 balls into the back buffer, the front buffer untouched", () => {
  const r = compileText(read(`samples/${NAME}.asm`), { baseDir: path.join(root, "samples") });
  if (!r.ok) throw new Error(r.error);
  const bytes = Array.from(r.bytes);
  const ram = new Uint8Array(0x10000);
  ram.set(bytes.slice(2), bytes[0] | (bytes[1] << 8));
  // GETIN: no key
  ram.set([0xA9, 0x00, 0x60], 0xFFE4);
  ram[0xE544] = 0x60;
  assert.throws(() => cpu(machine(ram)).call(0x080D, 8000000), /did not return/);
  assert.equal(ram[0xD031], 0, "$D031 is the turbo register, not RAM");

  // both buffers start as the same starfield; the balls differ in the back one only
  let diff = 0;
  for (let o = 0; o < 192 * 40; o++) if (ram[0x6000 + o] !== ram[0xA000 + o]) diff++;
  assert.ok(diff > 20 * 20, "the balls are in the back buffer");
  const stars = [0x00, 0xC0, 0x30, 0x0C, 0x03];
  for (let o = 0; o < 192 * 40; o++) assert.ok(stars.includes(ram[0x6000 + o]), `front buffer byte ${o}`);
  // every ball writes its colors into the back buffer's screen RAM, the front one stays clear
  const colored = ram.slice(0x8000, 0x8000 + 960).filter((v) => v).length;
  assert.ok(colored >= 20 * 4, `${colored} colored cells`);
  assert.equal(ram.slice(0x4000, 0x4000 + 1000).filter((v) => v).length, 0);
  assert.ok(ram.slice(0xD800, 0xDBE8).every((v) => v === 1), "color RAM white");
  // multicolor bitmap, bank 1 shown, the next frame waits for the IRQ
  assert.equal(ram[0xD011], 0x3B);
  assert.equal(ram[0xD016], 0x18);
  assert.equal(ram[0xD018], 0x08);
  assert.equal(ram[0xDD00] & 3, 2);
  assert.equal(ram[0x01], 0x36, "BASIC ROM off: the CPU reads the bitmap at $A000");
  // the first ball's save area (buffer 1: $4400, 48 bytes) holds background; later balls may save an earlier one
  for (let i = 0; i < 48; i++) assert.ok(stars.includes(ram[0x4400 + i]), `save byte ${i}`);
  assert.ok(ram.slice(0x4400 + 99 * 48, 0x4400 + 100 * 48).some((v) => v), "the 100th ball saved");
  assert.equal(ram[0x4400 + 100 * 48], 0, "no more than 100 balls saved");
});

// 100 balls for some frames, the flip done at once (flip_req reads 0): the finished buffer has no
// pixel outside the balls (the restore is exact), and every visible body pixel shows its own
// ball's color, except in cells three or more balls share (two color slots per cell).
vmaTest("software sprites: 100 balls, exact restore, own colors in cells shared by two", () => {
  const r = compileText(read(`samples/${NAME}.asm`), { baseDir: path.join(root, "samples") });
  if (!r.ok) throw new Error(r.error);
  const L = (n) => labelOf(r, n);
  const bytes = Array.from(r.bytes);
  const ram = new Uint8Array(0x10000);
  ram.set(bytes.slice(2), bytes[0] | (bytes[1] << 8));
  ram.set([0xA9, 0x00, 0x60], 0xFFE4);
  ram[L("count")] = 100;
  const flip = String(L("flip_req"));
  ram[0xE544] = 0x60;
  const mem = machine(ram, { extra: { [flip]: 0 } });
  const c = cpu(mem);
  c.sp = 0xFF;
  c.pc = 0x080D;
  const main = L("main_loop");
  for (let frames = 0, k = 0; frames <= 6; k++) {
    if (k > 8e6) throw new Error("no frame end");
    if (c.pc === main) frames++;
    c.step();
  }
  const done = ram[L("back")] ^ 1;
  const bm = done ? 0xA000 : 0x6000, scr = done ? 0x8000 : 0x4000, off = done ? 100 : 0;
  assert.equal(ram[L("drawn") + done], 100);
  const shape = ["...oo...", "..obbo..", ".obhhbo.", ".obhhbo.", "obhhbbbo", "obhbbbbo", "obbbbbbo", "obbbbbbo",
    "obbbbbbo", "obbbbbbo", "obbbbbbo", ".obbbbo.", ".obbbbo.", "..obbo..", "...oo...", "........"];
  const owner = new Int16Array(160 * 192).fill(-1), body = new Uint8Array(160 * 192), cells = new Map();
  for (let i = 0; i < 100; i++) {
    const bx = ram[L("oldx") + off + i], by = ram[L("oldy") + off + i];
    shape.forEach((row, y) => [...row].forEach((ch, x) => {
      if (ch === ".") return;
      const p = (by + y) * 160 + bx + x;
      owner[p] = i;
      body[p] = ch === "b" ? 1 : 0;
      if (ch === "b") {
        const cell = ((by + y) >> 3) * 40 + ((bx + x) >> 2);
        if (!cells.has(cell)) cells.set(cell, new Set());
        cells.get(cell).add(i);
      }
    }));
  }
  let stray = 0, wrong = 0, bodyPixels = 0;
  for (let y = 0; y < 192; y++) for (let x = 0; x < 160; x++) {
    const v = (ram[bm + (y >> 3) * 320 + (x >> 2) * 8 + (y & 7)] >> (6 - 2 * (x & 3))) & 3;
    const p = y * 160 + x, i = owner[p];
    if (i < 0) { if (v === 1 || v === 2) stray++; continue; }
    if (!body[p]) continue;
    const cell = (y >> 3) * 40 + (x >> 2);
    if (cells.get(cell).size >= 3) continue;
    bodyPixels++;
    const nib = ram[scr + cell];
    const color = v === 2 ? nib & 15 : v === 1 ? nib >> 4 : -1;
    if (color !== ram[L("ballcol") + (i & 15)]) wrong++;
  }
  assert.equal(stray, 0, "pixels left outside the balls");
  assert.ok(bodyPixels > 2000, `${bodyPixels} body pixels checked`);
  assert.equal(wrong, 0, "body pixels in another ball's color");
});
