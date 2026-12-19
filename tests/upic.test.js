// UPIC (www/upic.js): the .upic / Atari ST formats, the converter without cells, the editor mode, and the
// programs it writes (VMA and UltimateBasic) run cycle by cycle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const loadApp = require("./helpers/load-app.js");
const { compileText, vmaTest } = require("./helpers/vma-cli.js");
const { upicMachine, checkFrame } = require("./helpers/upic-machine.js");

const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const app = loadApp();
app.run(read("www/upic.js"));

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

vmaTest("the UPIC program uses VMA's macros and draws the picture", () => {
  const asm = app.run('_upicProgramAsm("p.bin")');
  for (const m of [".upic_palette", ".upic_init", ".upic_show", '.upic_load "p.bin"']) assert.ok(asm.includes("\n    " + m) || asm.includes("\n" + m), m);
  const m = upicMachine(compileText(asm, { files: { "p.bin": file(true) } }), 3969, 312);
  m.run(0x080D, m.at("main"));
  checkFrame(m.frame(3, m.at("main"), m.at("main") + 3), pix, 6);
});

const driver = () => compileText(app.run('_upicDriverAsm("p.bin")'), { basicStub: false, files: { "p.bin": file(true) } });

for (const [name, line, lines] of [["PAL", 3969, 312], ["NTSC", 4095, 263]]) {
  vmaTest(`UltimateBasic's driver, ${name}: cycle-exact, and it gives the machine back`, () => {
    const m = upicMachine(driver(), line, lines), { c, mem } = m;
    for (let a = 2; a < 256; a++) mem[a] = a ^ 0x5A;
    mem[1] = 0x37;
    const zp = () => Array.from(mem.slice(1, 256)).join();
    const before = zp();
    const call = (entry, frame) => {
      const sp = c.sp;
      mem[0x100 + sp] = 0xC0; mem[0x100 + sp - 1] = 0xFF; c.sp -= 2;      // returns to $C100
      const r = frame === undefined ? m.run(entry, 0xC100) : m.frame(frame, entry, 0xC100);
      assert.equal(c.sp, sp);
      assert.equal(zp(), before, "zero page and $01");
      return r;
    };
    call(0x1B06);                                                          // before upic_init: nothing
    call(0x1B00);
    assert.equal(m.uci.length, 50);
    call(0x1B03);
    assert.equal(mem[0x1B0C], 1);
    for (const phase of [0, 5, 11]) checkFrame(call(0x1B06, phase), pix, 6);
    call(0x1B09);
    assert.deepEqual([mem[0x1B0C], mem[0xD031], mem[0xD011] & 0x7F], [0, 0, 0x1B]);
  });
}

vmaTest("UltimateBasic's data file: zeros from $1000, the driver at $1B00, the picture at $2000", () => {
  const b = driver();
  assert.ok(b.ok, b.error);
  app.p = Array.from(b.bytes);
  const d = app.run("_upicUbData(p)");
  assert.equal(d.length, 0xB000);
  assert.ok(d.slice(0, 0xB00).every(v => v === 0));
  assert.equal(d[0xB00], 0x4C);
  const pic = file(true);
  assert.ok(pic.every((v, i) => d[0x1000 + i] === v));
  const ub = app.run('_upicProgramUb("p-ub.bin")');
  assert.match(ub, /incbin "p-ub\.bin", \$1000\norg \$C000/);
  for (const [n, at] of [["palette", "1B00"], ["init", "1B03"], ["show", "1B06"], ["off", "1B09"], ["ok", "1B0C"]]) assert.ok(ub.includes(`const upic_${n} = $${at} `), n);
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

vmaTest("a constant made of an expression keeps its text through the blocks", () => {
  app.s = ".const LEN = 754 + 2\n.const N = (LEN - 6) / 5\n* = $C000\n    LDX #N\n";
  const out = app.run("_vmaBlocksSource(parseExpertText(s)).text");
  assert.match(out, /\.const LEN = 754 \+ 2\n\.const N = \(LEN - 6\) \/ 5/);
  const r = compileText(out, { basicStub: false });
  assert.ok(r.ok, r.error);
  assert.deepEqual(Array.from(r.bytes).slice(2), [0xA2, 150]);
});
