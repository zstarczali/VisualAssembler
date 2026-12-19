// .upic_load / .upic_palette / .upic_init / .upic_show: the blocks, and the VMA's code run cycle by cycle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const loadApp = require("./helpers/load-app");
const { compileText, vmaTest } = require("./helpers/vma-cli");
const { upicMachine, checkFrame } = require("./helpers/upic-machine");

const app = loadApp();
app.run(fs.readFileSync(path.join(__dirname, "../www/upic.js"), "utf8"));
const pix = new Uint8Array(64000);
for (let i = 0; i < 64000; i++) pix[i] = (i * 7 + ((i / 320) | 0) * 3) & 15;
app.pix = pix;
const upic = Uint8Array.from(app.run("_upicEncodeFile(pix, _C64_PALETTES.pepto, 6)"));
const machine = (line, lines, shift, mhz) => upicMachine(compileText(SRC(shift), { files: { "p.upic": upic } }), line, lines, mhz);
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

for (const [name, line, lines, shift] of [["PAL", 3969, 312, 0], ["NTSC", 4095, 263, 0], ["PAL shifted", 3969, 312, -13]]) {
  vmaTest(`${name}: every pixel reaches $D020 in its own 8 cycles`, () => {
    const m = machine(line, lines, shift ? String(shift) : "");
    m.run(m.at("go"), m.at("ready"));
    assert.equal(m.c.cf, 0);
    const want = Array.from(app.run("_C64_PALETTES.pepto")).flatMap((v) => [v >> 16, (v >> 8) & 255, v & 255]);
    assert.deepEqual(m.uci, [4, 0x52, ...want]);
    for (let phase = 0; phase < 14; phase += 3) {
      checkFrame(m.frame(phase), pix, 6, shift);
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
