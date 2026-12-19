// UPIC (www/upic.js): the .upic / Atari ST formats, the converter without cells, the editor mode, and the
// viewer run cycle by cycle: which colour is on $D020 at which cycle of which raster line.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const loadApp = require("./helpers/load-app.js");
const { cpu } = require("./mini6502.js");
const { compileText, labelOf, loadPrg, vmaTest } = require("./helpers/vma-cli.js");

const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const app = loadApp();
app.run(read("www/upic.js"));
const CYC = Array.from(app.run("_OP_CYCLES")), PENALTY = new Set(Array.from(app.run("_OP_PAGE_PENALTY")));
const FIRST = app.run("_UPIC_FIRST_WRITE");

const pix = new Uint8Array(64000);
for (let i = 0; i < 64000; i++) pix[i] = (i * 7 + ((i / 320) | 0) * 3) & 15;
app.pix = pix;
const file = own => Uint8Array.from(app.run(`_upicEncode(pix, _C64_PALETTES.pepto, 6, ${own})`));

test("a .upic file is Upic 1.3: 384×256, the picture in the C64's window", () => {
  app.f = app.run("_upicEncodeFile(pix, _C64_PALETTES.pepto, 6)");
  assert.equal(app.f.length, 49408);
  assert.equal(Buffer.from(app.f.slice(0, 16)).toString("hex"), "55706963312e33ae" + "80010001100000c0");
  assert.equal(app.f[256], 0x66);
  assert.equal(app.f[256 + 16 * 256 + 26] & 15, pix[0]);
  let r = app.run("_upicDecodeFile(f)");
  assert.deepEqual(Array.from(r.pix), Array.from(pix));
  assert.deepEqual(Array.from(r.colors), Array.from(app.run("_C64_PALETTES.pepto")));
  assert.deepEqual([r.border, r.cut], [6, false]);
  app.f[256 + 5] = 0x16;
  assert.equal(app.run("_upicDecodeFile(f)").cut, true);
  app.f = app.f.slice(256);                                      // converter 1.2: no header, no colours
  r = app.run("_upicDecodeFile(f)");
  assert.equal(r.colors, null);
  assert.deepEqual(Array.from(r.pix), Array.from(pix));
});

test("the viewer's data file round-trips the pixels, the colours and the border", () => {
  app.f = file(true);
  assert.equal(app.f.length, 40960);
  const r = app.run("_upicDecode(f)");
  assert.deepEqual(Array.from(r.pix), Array.from(pix));
  assert.deepEqual(Array.from(r.colors), Array.from(app.run("_C64_PALETTES.pepto")));
  assert.equal(r.border, 6);
  app.f = file(false);
  assert.equal(app.run("_upicDecode(f)").colors, null);
  app.f[256 + 200] = 0;
  assert.equal(app.run("_upicDecode(f)"), null);
});

test("Atari ST .pi1 and .neo: 4 interleaved bitplanes, ST and STE colours", () => {
  for (const [size, palAt, pixAt] of [[32034, 2, 34], [32066, 2, 34], [32128, 4, 128]]) {
    const f = new Uint8Array(size);
    f[palAt + 2] = 0x07; f[palAt + 3] = 0x40;                    // colour 1 = $740
    for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++)
      for (let p = 0; p < 4; p++)
        if ((pix[y * 320 + x] >> p) & 1) f[pixAt + y * 160 + (x >> 4) * 8 + p * 2 + ((x >> 3) & 1)] |= 0x80 >> (x & 7);
    app.f = f;
    const r = app.run("_upicDecodeSt(f)");
    assert.deepEqual(Array.from(r.pix), Array.from(pix));
    assert.equal(r.colors[1], 0xFF9200);
    f[palAt + 2] = 0x0F;                                         // an STE bit anywhere: 4 bits a channel
    assert.equal(app.run("_upicDecodeSt(f)").colors[1] >> 16, 0xFF);
  }
  app.f = new Uint8Array(32000);
  assert.equal(app.run("_upicDecodeSt(f)"), null);
});

test("the converter has no cells in UPIC, and keeps a picture of 16 colours exact", () => {
  const colours = Array.from({ length: 16 }, (_, i) => [(i * 37) & 255, (i * 91) & 255, (i * 151) & 255]);
  app.rgba = new Uint8ClampedArray(64000 * 4);
  for (let i = 0; i < 64000; i++) app.rgba.set([...colours[pix[i]], 255], i * 4);
  const r = app.run('_hgPngConvert(rgba, 320, 200, false, { upic: true, upicPalette: "optimal", dither: "none" })');
  assert.equal(r.upic, true);
  assert.equal(r.colors.length, 16);
  for (let i = 0; i < 64000; i += 7) {
    const c = r.colors[r.pix[i]], want = colours[pix[i]];
    [c >> 16, (c >> 8) & 255, c & 255].forEach((v, k) => assert.ok(Math.abs(v - want[k]) <= 2, `pixel ${i}: ${v} for ${want[k]}`));
  }
  assert.equal(app.run('_hgPngConvert(rgba, 320, 200, false, { upic: true, upicPalette: "editor", dither: "fs" }).colors'), null);
});

// The viewer on a machine with a cycle clock: `line` cycles a raster line, `lines` a frame; $D012, $D011
// bit 7 and CIA 2 timer A (one count per 63 cycles) come from it. Returns the $D020 writes of one
// upic_show started `phase` cycles into raster line 10.
function machine(line, lines, { mhz = 64, own = false } = {}) {
  const build = compileText(app.run('_upicProgramAsm("p.upic")'), { files: { "p.upic": file(own) } });
  assert.ok(build.ok, build.error);
  const { mem } = loadPrg(build.bytes);
  const at = n => labelOf(build, n);
  let now = 0, acc = 0, timer0 = 0, timer = 0, rec = null;
  const uci = [];
  const ras = () => Math.floor(acc / line) % lines;
  const ram = new Proxy(mem, {
    get(t, k) {
      const a = typeof k === "string" ? +k : NaN;
      if (a >= 0xD000 && a < 0xE000) {
        if (a === 0xD012) return ras() & 255;
        if (a === 0xD011) return (t[a] & 0x7F) | (ras() > 255 ? 0x80 : 0);
        if (a === 0xDD04) return (0xFFFF - timer) & 255;
        if (a === 0xDD05) return (0xFFFF - timer) >> 8;
        if (a === 0xDF1D) return 0xC9;
        if (a === 0xDF1C) return 0;
      }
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
  const step = () => {
    const op = mem[c.pc], pc = c.pc;
    let n = CYC[op];
    if (PENALTY.has(op)) {
      const izy = (op & 0x1F) === 0x11, zp = mem[pc + 1];
      const lo = izy ? mem[zp] : zp, idx = izy || (op & 0x1F) === 0x19 || op === 0xBE ? c.y : c.x;
      if (lo + idx > 255) n++;
    }
    acc = now + n;                    // the access is the instruction's last cycle
    c.step();
    if ((op & 0x1F) === 0x10 && c.pc !== pc + 2) n += (c.pc ^ (pc + 2)) & 0xFF00 ? 2 : 1;
    now += n;
  };
  const call = name => {
    const sp = c.sp;
    mem[0x100 + c.sp] = 0xFF; mem[0x100 + c.sp - 1] = 0xEF; c.sp -= 2;
    c.pc = at(name);
    for (let k = 0; k < 8e6; k++) { if (c.sp === sp) return; step(); }
    assert.fail(name + " did not return");
  };
  return {
    c, mem, uci, call, at,
    frame(phase) { now = line * 10 + phase; rec = []; call("upic_show"); const r = rec; rec = null; return { writes: r, end: now / line }; }
  };
}

for (const [name, line, lines, mem02] of [["PAL", 63 * 63, 312, 1], ["NTSC", 65 * 63, 263, 0]]) {
  vmaTest(`${name}: every pixel reaches $D020 in its own 8 cycles, whatever phase the sync starts in`, () => {
    const m = machine(line, lines);
    m.call("upic_init");
    // $02: 0 = PAL
    assert.equal(m.mem[2] === 0 ? 1 : 0, mem02);
    for (let phase = 0; phase < 14; phase++) {
      const { writes, end } = m.frame(phase);
      assert.equal(writes.length, 200 * 321);
      assert.ok(end < 252, "done right after the last row");
      for (let y = 0; y < 200; y++) for (let x = 0; x <= 320; x++) {
        const [row, cyc, col] = writes[y * 321 + x];
        if (row !== 51 + y) assert.fail(`phase ${phase} row ${y} pixel ${x}: raster line ${row}`);
        if (x === 320) { assert.equal(col, 6, "the border colour after the row"); continue; }
        const late = cyc - (FIRST + (x >> 3) * 63 + (x & 7) * 8);
        if (late > 0 || late < -1) assert.fail(`phase ${phase} row ${y} pixel ${x}: ${late} cycles off`);
        if (col !== pix[y * 320 + x]) assert.fail(`row ${y} pixel ${x}: colour ${col}`);
      }
    }
  });
}

vmaTest("the speed test passes at 64 MHz only; the colours go to the command interface", () => {
  for (const [mhz, carry] of [[64, 0], [48, 1], [1, 1]]) {
    const m = machine(3969, 312, { mhz });
    if (mhz === 1) m.mem[m.at("speed_try") + 1] = 3;
    m.call("upic_speed");
    assert.equal(m.c.cf, carry, mhz + " MHz");
  }
  const m = machine(3969, 312, { own: true });
  m.call("upic_palette");
  const want = Array.from(app.run("_C64_PALETTES.pepto")).flatMap(v => [v >> 16, (v >> 8) & 255, v & 255]);
  assert.deepEqual(m.uci, [4, 0x52, ...want]);
});

vmaTest("the sample: .vas and .asm agree, it builds, and the menu has it", () => {
  const asm = read("samples/upic-demo.asm").replace(/\r\n/g, "\n");
  assert.equal(JSON.parse(read("samples/upic-demo.vas")).expertText, asm);
  assert.equal(asm, app.run('_upicProgramAsm("upic-demo.bin")'), "rebuild: node scripts/build-upic-sample.mjs");
  const r = compileText(asm, { baseDir: path.join(root, "samples") });
  assert.ok(r.ok, r.error);
  const select = read("www/index.html").match(/<select id="sample-select"[\s\S]*?<\/select>/)[0];
  assert.equal([...select.matchAll(/<option value="([^"]+)"/g)].findIndex(o => o[1] === "upic-demo"), 43);
});

test("switching modes: to UPIC keeps the picture, the undo brings the mode back", () => {
  const r = app.run(`(function() {
    _hgInit(); _hgUpic = false; _hgMulti = false; _hgSet(5, 5, 2);
    _upicSetMode("upic");
    const kept = _hgGet(5, 5);
    for (let x = 0; x < 16; x++) _hgSet(x, 0, x);       // 16 colours in two cells
    const free = Array.from({ length: 16 }, function(_, x) { return _hgGet(x, 0); });
    _hgUndoOp();
    return { kept: kept, free: free, mode: _hgMode(), back: _hgGet(5, 5) };
  })()`);
  assert.equal(r.kept, 2);
  assert.deepEqual(Array.from(r.free), Array.from({ length: 16 }, (_, i) => i));
  assert.equal(r.mode, "hires");
  assert.equal(r.back, 2);
});
