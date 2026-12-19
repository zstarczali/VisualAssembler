// .upic_load / .upic_palette / .upic_init / .upic_show: the blocks, and the VMA's code run cycle by cycle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const loadApp = require("./helpers/load-app");
const { compileText, loadPrg, labelOf, vmaTest } = require("./helpers/vma-cli");
const { cpu } = require("./mini6502");

const app = loadApp();
app.run(fs.readFileSync(path.join(__dirname, "../www/upic.js"), "utf8"));
const CYC = Array.from(app.run("_OP_CYCLES")), PENALTY = new Set(Array.from(app.run("_OP_PAGE_PENALTY")));
const FIRST = app.run("_UPIC_FIRST_WRITE");
const pix = new Uint8Array(64000);
for (let i = 0; i < 64000; i++) pix[i] = (i * 7 + ((i / 320) | 0) * 3) & 15;
app.pix = pix;
const upic = Uint8Array.from(app.run("_upicEncodeFile(pix, _C64_PALETTES.pepto, 6)"));
const SRC = (shift = "") => `* = $0900
go:
    .upic_palette
    .upic_init ${shift}
ready:
    nop
one:
    .upic_show
shown:
    rts
    .upic_load "p.upic"
`;

test("source and blocks round-trip, with their errors", () => {
  const src = '.upic_load "a.upic"\n.upic_palette\n.upic_init\n.upic_init -8\n.upic_show';
  const r = app.run(`parseExpertText(${JSON.stringify(src)}).map(b => [b.mnemonic, _blockToExpertLine(b), b.validationError])`);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), [["UPIC_LOAD", '.upic_load "a.upic"', ""], ["UPIC_PALETTE", ".upic_palette", ""],
    ["UPIC_INIT", ".upic_init", ""], ["UPIC_INIT", ".upic_init -8", ""], ["UPIC_SHOW", ".upic_show", ""]]);
  assert.equal(app.run('parseExpertText(".upic_load")[0].validationError'), app.run('t("upicNeedsFile")'));
  app.f = Array.from(upic);
  assert.equal(app.run('_incBinBlockError({ incBinUpic: true, incBinBytes: f })'), "");
  assert.equal(app.run('_incBinBlockError({ incBinUpic: true, incBinBytes: [1, 2] })'), app.run('t("upicBadFile")'));
});

// 64 MHz with a cycle clock; records the $D020 writes
function machine(line, lines, shift, mhz = 64) {
  const build = compileText(SRC(shift), { files: { "p.upic": upic } });
  assert.ok(build.ok, build.error);
  const { mem } = loadPrg(build.bytes);
  let now = 0, acc = 0, timer0 = 0, timer = 0, rec = null;
  const uci = [], ras = () => Math.floor(acc / line) % lines;
  const ram = new Proxy(mem, {
    get(t, k) {
      const a = typeof k === "string" ? +k : NaN;
      if (a === 0xD012) return ras() & 255;
      if (a === 0xD011) return (t[a] & 0x7F) | (ras() > 255 ? 0x80 : 0);
      if (a === 0xDD04) return (0xFFFF - timer) & 255;
      if (a === 0xDD05) return (0xFFFF - timer) >> 8;
      if (a === 0xDF1D) return 0xC9;
      if (a === 0xDF1C) return 0;
      return t[k];
    },
    set(t, k, v) {
      const a = +k;
      if (a === 0xDD0E) { if (v & 1) timer0 = acc; else timer = Math.round((acc - timer0) / 63 * 64 / mhz); }
      if (a === 0xDF1D) uci.push(v);
      if (a === 0xD020 && rec) rec.push([Math.floor(acc / line) % lines, acc % line, v & 15]);
      t[k] = v;
      return true;
    }
  });
  const c = cpu(ram);
  const run = (from, to) => {
    c.pc = from;
    for (let k = 0; c.pc !== to; k++) {
      assert.ok(k < 2e7, "runs into the weeds");
      const op = mem[c.pc], pc = c.pc;
      let n = CYC[op];
      if (PENALTY.has(op)) {
        const izy = (op & 0x1F) === 0x11, zp = mem[pc + 1], lo = izy ? mem[zp] : zp;
        if (lo + (izy || (op & 0x1F) === 0x19 || op === 0xBE ? c.y : c.x) > 255) n++;
      }
      acc = now + n;
      c.step();
      if ((op & 0x1F) === 0x10 && c.pc !== pc + 2) n += (c.pc ^ (pc + 2)) & 0xFF00 ? 2 : 1;
      now += n;
    }
  };
  const at = (n) => labelOf(build, n);
  return { c, mem, uci, at, run, frame(phase) { now = line * 10 + phase; rec = []; run(at("one"), at("shown")); const r = rec; rec = null; return r; } };
}

for (const [name, line, lines, shift] of [["PAL", 3969, 312, 0], ["NTSC", 4095, 263, 0], ["PAL shifted", 3969, 312, -13]]) {
  vmaTest(`${name}: every pixel reaches $D020 in its own 8 cycles`, () => {
    const m = machine(line, lines, shift ? String(shift) : "");
    m.run(m.at("go"), m.at("ready"));
    assert.equal(m.c.cf, 0);
    const want = Array.from(app.run("_C64_PALETTES.pepto")).flatMap((v) => [v >> 16, (v >> 8) & 255, v & 255]);
    assert.deepEqual(m.uci, [4, 0x52, ...want]);
    for (let phase = 0; phase < 14; phase += 3) {
      const w = m.frame(phase);
      assert.equal(w.length, 200 * 321);
      for (let i = 0; i < w.length; i++) {
        const y = (i / 321) | 0, x = i % 321, [row, cyc, col] = w[i];
        if (row !== 51 + y || col !== (x === 320 ? 6 : pix[y * 320 + x])) assert.fail(`row ${y} pixel ${x}: line ${row} colour ${col}`);
        const late = cyc - (FIRST + shift + (x >> 3) * 63 + (x & 7) * 8);
        if (x < 320 && (late > 0 || late < -1)) assert.fail(`phase ${phase} row ${y} pixel ${x}: ${late} cycles off`);
      }
    }
  });
}

vmaTest("without 64 MHz: carry set, 1 MHz again, ROMs and screen untouched", () => {
  const m = machine(3969, 312, "", 48);
  m.mem[0x01] = 0x37; m.mem[0xD011] = 0x1B;
  m.run(m.at("go"), m.at("ready"));
  assert.deepEqual([m.c.cf, m.mem[0xD031], m.mem[1], m.mem[0xD011]], [1, 0, 0x37, 0x1B]);
});

vmaTest("the compiler's errors", () => {
  const keys = (src, f) => { const r = compileText(src, { files: f ? { "p.upic": f } : {} }); return r.ok ? [] : r.errors.map((e) => e.key); };
  assert.deepEqual(keys("* = $0900\n.upic_show\n"), ["upicShowNeedsInit"]);
  assert.deepEqual(keys("* = $0900\n.upic_init 301\n"), ["upicShiftRange"]);
  assert.deepEqual(keys("* = $0F00\n.upic_init\n"), ["upicMemory"]);
  assert.deepEqual(keys('* = $0900\n.upic_load "p.upic"\n', Uint8Array.from([1, 2, 3])), ["upicBadFile"]);
  assert.deepEqual(keys('* = $0900\n.upic_load ""\n'), ["upicNeedsFile"]);
});
