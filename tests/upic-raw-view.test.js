// The UPIC editor (upic.js _upe*) on a raw pixel .bin: a .bin of byte columns, two pixels a byte, its column height
// found by how well neighbouring columns match; project-tree routing of .bin and plain text files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const loadApp = require("./helpers/load-app.js");

const app = loadApp();
app.run(fs.readFileSync(path.join(__dirname, "..", "www", "upic.js"), "utf8"));

// A picture w × h (index colours) stored as UPIC stores the screen: byte column after byte column.
function columns(w, h, at) {
  const out = new Uint8Array((w / 2) * h);
  for (let c = 0; c < w / 2; c++) for (let y = 0; y < h; y++) out[c * h + y] = at(2 * c, y) | (at(2 * c + 1, y) << 4);
  return out;
}
// detail in both directions: neighbouring pixels match more often than pixels further apart
const land = (x, y) => (((x + 1) >> 1) + y * 5 + ((x * 7 + y * 3) % 23 === 0 ? 5 : 0)) & 15;

test("the column height is found for pictures of many shapes", () => {
  for (const [w, h] of [[256, 16], [256, 59], [512, 61], [304, 86], [320, 56], [256, 108]]) {
    app.b = columns(w, h, land);
    assert.equal(app.run("_upicRawHeight(b)"), h, `${w}×${h}`);
  }
});

test("glyphs of 8 rows give height 8", () => {
  app.b = columns(2048, 8, (x, y) => ((x >> 3) * 5 + y * ((x & 7) + 1)) & 15);
  assert.equal(app.run("_upicRawHeight(b)"), 8);
});

test("no height for a length no height between 8 and 256 divides", () => {
  app.b = new Uint8Array(2579);
  assert.equal(app.run("_upicRawHeight(b)"), 0);
});

test("pixels: low nibble left, strips of `wrap` columns under each other, past the data 255", () => {
  app.b = Uint8Array.from([0x21, 0x43, 0x65, 0x87, 0xA9]);
  const r = app.run("_upicRawPixels(b, 2, 2)");
  assert.deepEqual([r.w, r.h, r.cols], [4, 4, 3]);
  assert.deepEqual(Array.from(r.pix), [1, 2, 5, 6, 3, 4, 7, 8, 9, 10, 255, 255, 255, 255, 255, 255]);
});

test("the palette whose number is the file's", () => {
  app.pals = [{ name: "palette0.vpl" }, { name: "palette1.vpl" }, { name: "palette3.vpl" }];
  assert.deepEqual(["font3.bin", "land1_layer2.bin", "logo.bin", "spr7.bin"].map((n) => app.run(`_upicRawPaletteIndex(${JSON.stringify(n)}, pals)`)), [2, 1, 0, 0]);
});

test("a .bin goes to the UPIC editor, a small font .bin to the char editor, text files to the text editor", () => {
  const r = app.run(`[
    _studioAssetEditor("C:/g/gen/spr0.bin"), _studioAssetEditor("C:/g/gen/font0.bin", 18432), _studioAssetEditor("C:/g/font.bin", 2048),
    _studioTextFile("chunks.txt"), _studioTextFile("build.BAT"), _studioTextFile("main.asm"), _projOpensInSystem("chunks.txt"), _projOpensInSystem("x.png")
  ]`);
  assert.deepEqual([...r], ["raw", "raw", "font", true, true, false, false, true]);
});

test("saving writes the bytes back in the layout they came in, wrapped or not, a short last column too", () => {
  app.b = Uint8Array.from({ length: 1000 }, (_, i) => (i * 37 + (i >> 3)) & 255);
  for (const [h, wrap] of [[8, 0], [8, 16], [7, 5], [200, 0], [1000, 0], [3, 64]]) {
    const r = app.run(`(() => { const r = _upicRawPixels(b, ${h}, ${wrap}); const pix = r.pix.map((v) => v === 255 ? 0 : v);
      return { lay: _upicRawLayout(b.length, ${h}, ${wrap}), w: r.w, h: r.h, out: _upicRawEncode(pix, r.w, b.length, ${h}, ${wrap}) }; })()`);
    assert.deepEqual([r.lay.w, r.lay.h], [r.w, r.h], `layout ${h}/${wrap}`);
    assert.deepEqual(Array.from(r.out), Array.from(app.b), `bytes ${h}/${wrap}`);
  }
});

test("a drawn pixel lands in its byte: column, row, nibble", () => {
  // 3 columns of 2 rows, 2 columns a strip: a 4×4 picture, the third column under the first two
  const pix = new Uint8Array(4 * 4);
  pix[3 * 4 + 0] = 9;   // strip 1 → column 2, row 1, left (low nibble)
  pix[0 * 4 + 3] = 5;   // strip 0 → column 1, row 0, right (high nibble)
  app.pix = pix;
  assert.deepEqual(Array.from(app.run("_upicRawEncode(pix, 4, 6, 2, 2)")), [0, 0, 0x50, 0, 0, 0x09]);
});

test("the UPIC picture of the Hi-Res engine takes any size", () => {
  const r = app.run(`(() => {
    _hgPaper = 0; _hgUpic = true; _hgMulti = false; _hgUpicSize(96, 50);
    _hgSet(95, 49, 7); _hgSet(96, 0, 3);
    const snap = _hgSnapshot(); _hgUpicSize(320, 200); _hgRestore(snap);
    return [_hgW(), _hgH(), _hgGet(95, 49), _hgPixU.length, _hgGet(0, 1)];
  })()`);
  assert.deepEqual([...r], [96, 50, 7, 4800, 0]);
});

const open = (bytes, file) => app.run(`(async () => {
  const log = [];
  window.electronAPI = { readBinFile: async () => ({ ok: true, bytes: ${JSON.stringify(Array.from(bytes))} }), openPathDefault: async (p) => log.push("system " + p) };
  globalThis._upeOpen = async (p, b) => log.push("editor " + b.length);
  _ceLoadBytes = (b) => log.push("char " + b.length);
  const handled = await _studioOpenAsset(${JSON.stringify(file)});
  return { handled, log };
})()`);

test("a font .bin too big for a charset opens in the UPIC editor (it did nothing before)", async () => {
  const r = await open(new Uint8Array(18432), "C:/g/gen/font0.bin");
  assert.equal(r.handled, true);
  assert.deepEqual([...r.log], ["editor 18432"]);
});

test("a .bin another VA editor saved goes to the system's program", async () => {
  app.payload = new Uint8Array(1000);
  const bytes = app.run(`_vaBuildBinWithMeta(payload, { kind: "me-map" })`);
  if (!bytes) return;
  const r = await open(bytes, "C:/g/level.bin");
  assert.deepEqual([...r.log], ["system C:/g/level.bin"]);
});

test("the C editor's plain mode: not C, not built", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "www", "oscar64.js"), "utf8").replace(/\r\n/g, "\n");
  const ctx = {};
  require("node:vm").runInNewContext(src.match(/function _oscPlain[\s\S]*?\n}\n/)[0] + ";this.f = _oscPlain;", ctx);
  assert.deepEqual([{ path: "a/b.txt" }, { path: "a/b.c" }, { path: "x.H" }, { path: "" }, null].map(ctx.f), [true, false, false, false, false]);
});

// A packed area (a game's sprites): every column only its drawn rows, wherever it fit, and a source
// that lists the places (assets.asm of ChristmasDelivery: spc_page / _row / _h / _top, spr_fl / _fh / _w).
test("a column table puts the packed columns back into their pictures, and saving writes them back", () => {
  const asm = [
    "spr_fl:", "    .byte 0, 2", "spr_fh:", "    .byte 0, 0", "spr_w:", "    .byte 2, 1",
    "spc_top:", "    .byte 1, 0, 2", "spc_h:", "    .byte 3, 2, 1",
    "spc_page:", "    .byte $20, $21, $20", "spc_row:", "    .byte 200, 200, 203"
  ].join("\n");
  const tabs = app.run(`_upicAsmTables(${JSON.stringify(asm)})`);
  assert.deepEqual([...tabs.spc_page], [0x20, 0x21, 0x20]);
  // 2 pages of 4 rows (len % 160 does not hold: H = the deepest row)
  const bytes = [0x21, 0x43, 0x65, 0x87, 0xA9, 0xCB, 0, 0];
  const r = app.run(`(() => { const m = _upicTableMap(_upicAsmTables(${JSON.stringify(asm)}), 8); const b = Uint8Array.from(${JSON.stringify(bytes)});
    const pix = _upicMapPixels(b, m); pix[1 * m.w + 0] = 15; return { m, pix: Array.from(pix), back: Array.from(_upicMapEncode(pix, m, b)), at: _upicMapAt(m, 3, 0) }; })()`);
  assert.equal(r.m.w, 8);                                  // picture 1: 2 columns, a gap, picture 2: 1 column
  assert.equal(r.m.h, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(r.m.runs.map((x) => [x.off, x.len, x.x, x.y]))), [[0, 3, 0, 1], [4, 2, 1, 0], [3, 1, 3, 2]]);
  assert.equal(r.pix[2 * 8 + 0], 0x3);                      // byte 1 (0x43) low nibble at row 2
  assert.equal(r.pix[0], 255);                              // no byte there
  assert.deepEqual([...r.back], [0x2F, 0x43, 0x65, 0x87, 0xA9, 0xCB, 0, 0]);
  assert.deepEqual({ ...r.at }, { off: 4, col: 1 });
  assert.equal(app.run(`_upicTableMap(_upicAsmTables("x_page:\\n .byte 0\\nx_row:\\n .byte 0\\nx_h:\\n .byte 9"), 8)`), null);
});

// Any file long enough fits a table: only the table's own files open with it (font0.bin, logo.bin: byte columns).
test("a column table is the default only for the files it is about", () => {
  const asm = "spr_fl:\n .byte 0\nspr_w:\n .byte 1\nspc_h:\n .byte 2\nspc_page:\n .byte 0\nspc_row:\n .byte 0\n";
  const is = (name, src = asm) => app.run(`_upicTableFor(_upicTableMap(_upicAsmTables(${JSON.stringify(asm)}), 64), ${JSON.stringify(name)}, ${JSON.stringify(src)})`);
  assert.equal(is("spr0.bin"), true);
  assert.equal(is("spc_1.bin"), true);
  assert.equal(is("font0.bin"), false);
  assert.equal(is("logo.bin"), false);
  assert.equal(is("land0_layer3.bin"), false);
  assert.equal(is("sheet.bin", asm + '; .incbin "sheet.bin"\n'), true);
});
