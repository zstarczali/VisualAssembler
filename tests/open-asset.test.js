// Data files clicked in a project tree open in their own editor (_studioOpenAsset): a Koala picture in the Hi-Res editor, a charset in the char editor.
const test = require("node:test");
const assert = require("node:assert/strict");
const loadApp = require("./helpers/load-app");

const app = loadApp();

test("only .koa / .koala files belong to the Hi-Res editor (any other .bin: the UPIC pixel viewer)", () => {
  const r = app.run(`["pic.koa", "PIC.KOALA", "a/b/title.koa", "pic.png", "koa.bin", "main.asm"].map((n) => _studioAssetEditor(n))`);
  assert.deepEqual([...r], ["hires", "hires", "hires", "", "raw", ""]);
});

const open = (bytes, path = "C:/p/pic.koa") => app.run(`(async () => {
  const log = [];
  window.electronAPI = { readBinFile: async (p) => { log.push("read " + p); return { ok: true, bytes: ${JSON.stringify(bytes)} }; } };
  document = { getElementById: (id) => (id === "hires-editor-btn" ? { click() { log.push("editor"); } } : null) };
  _hgImportKoala = (b) => { log.push("koala " + b.length); return b.length === 10003 || b.length === 10001; };
  showViceToast = (msg, err) => log.push("toast " + !!err);
  const handled = await _studioOpenAsset(${JSON.stringify(path)});
  return { handled, log };
})()`);

test("a Koala file is read, the Hi-Res editor opens and imports it", async () => {
  const r = await open(Array(10003).fill(0));
  assert.equal(r.handled, true);
  assert.deepEqual([...r.log], ["read C:/p/pic.koa", "editor", "koala 10003"]);
});

test("a file that is not a Koala picture opens the editor with a warning", async () => {
  const r = await open([1, 2, 3]);
  assert.deepEqual([...r.log], ["read C:/p/pic.koa", "editor", "koala 3", "toast true"]);
});

test("other files are left to the caller", async () => {
  const r = await open([], "C:/p/pic.png");
  assert.equal(r.handled, false);
  assert.deepEqual([...r.log], []);
});

// Charsets: .64c / .chr / .fnt, or a small .bin named or kept as a font, open in the char editor.
test("charset files are told by their extension, or a .bin by its name / folder and size", () => {
  const r = app.run(`[
    _studioAssetEditor("C:/g/font.64c"), _studioAssetEditor("C:/g/x.chr"), _studioAssetEditor("C:/g/x.fnt"),
    _studioAssetEditor("C:/g/fonts/font03.bin", 513), _studioAssetEditor("C:/g/charset/level.bin", 2048),
    _studioAssetEditor("C:/g/font.bin", 9000), _studioAssetEditor("C:/g/sprites.bin", 512), _studioAssetEditor("C:/g/music.bin")
  ]`);
  assert.deepEqual([...r], ["font", "font", "font", "font", "font", "raw", "raw", "raw"]);
});

test("a load address in front of a charset is dropped, a first character is not", () => {
  const r = app.run(`[
    _ceCharsetData(new Uint8Array([0x00, 0x20, ...Array(511).fill(1)])).length,   // $2000 + 64 chars less the last 0
    _ceCharsetData(new Uint8Array([0x00, 0x38, ...Array(2048).fill(1)])).length,  // $3800 + 256 chars
    _ceCharsetData(new Uint8Array([0x00, 0x3c, ...Array(509).fill(1)])).length,   // 511, no address: '@' starts 00 3C
    _ceCharsetData(new Uint8Array(2048)).length                                    // a whole raw charset
  ]`);
  assert.deepEqual([...r], [511, 2048, 511, 2048]);
});

// C64 sprites open in the sprite editor; UPIC pixels, also called spr0.bin, in the UPIC editor.
const sprites = (n, last = () => 0) => Array.from({ length: n * 64 }, (_, i) => (i % 64 === 63 ? last(i >> 6) : (i * 37 + 11) & 255));
const pixels = (n) => Array.from({ length: n * 64 }, (_, i) => 0x77 + ((i * 7) & 0x88));

test("a sprite .bin is told by its name or folder and its 64th bytes", () => {
  app.files = {
    plain: sprites(8), coloured: sprites(8, (k) => 0x80 | k), loadAddress: [0x00, 0x20, ...sprites(2)],
    upic: pixels(140), odd: sprites(2).slice(0, 100)
  };
  const is = (path, key) => app.run(`_studioIsSpriteBin(${JSON.stringify(path)}, Uint8Array.from(files.${key}))`);
  assert.equal(is("C:/g/gen/sprites.bin", "plain"), true);
  assert.equal(is("C:\\g\\gen\\credit_sprites.bin", "plain"), true);
  assert.equal(is("C:/g/sprs.bin", "coloured"), true);
  assert.equal(is("C:/g/spr_hero.bin", "loadAddress"), true);
  assert.equal(is("C:/g/sprites/hero.bin", "plain"), true);
  assert.equal(is("C:/g/gen/spr0.bin", "upic"), false);
  assert.equal(is("C:/g/sprites.bin", "odd"), false);
  assert.equal(is("C:/g/music.bin", "plain"), false);
  assert.equal(is("C:/g/spring.bin", "plain"), false);
});

const openBin = (bytes, path, { as = "", tables = [] } = {}) => app.run(`(async () => {
  const log = [];
  window.electronAPI = { readBinFile: async () => ({ ok: true, bytes: ${JSON.stringify(bytes)} }) };
  document = { getElementById: (id) => (id === "sprite-editor-btn" ? { click() { log.push("sprite editor"); } } : null) };
  globalThis._upicTableMaps = async () => ${JSON.stringify(tables)};
  globalThis._upeOpen = async (p, b) => log.push("upic " + b.length);
  _spOpenBin = (b) => log.push("sprites " + b.length);
  await _studioOpenAsset(${JSON.stringify(path)}, ${JSON.stringify(as)});
  return log;
})()`);

test("sprites open in the sprite editor, UPIC sheets in the UPIC editor, the menu can choose the other", async () => {
  assert.deepEqual([...await openBin(sprites(4), "C:/g/sprites.bin")], ["sprite editor", "sprites 256"]);
  assert.deepEqual([...await openBin([0, 32, ...sprites(4)], "C:/g/sprites.bin")], ["sprite editor", "sprites 256"]);
  assert.deepEqual([...await openBin(pixels(140), "C:/g/spr0.bin")], ["upic 8960"]);
  assert.deepEqual([...await openBin(sprites(4), "C:/g/spr0.bin", { tables: [{ match: true }] })], ["upic 256"]);
  assert.deepEqual([...await openBin(sprites(4), "C:/g/sprites.bin", { as: "raw" })], ["upic 256"]);
  assert.deepEqual([...await openBin(sprites(4), "C:/g/hero.bin", { as: "sprite" })], ["sprite editor", "sprites 256"]);
});

test("a sprite file without colour bytes: hires or multicolor from its pixels", () => {
  const fill = (v) => JSON.stringify(Array.from({ length: 64 }, (_, i) => (i % 64 === 63 ? 0 : v)));
  const r = app.run(`[_spGuessMulti(${fill(0xaa)}), _spGuessMulti(${fill(0x55)}), _spGuessMulti(${fill(0xff)}), _spGuessMulti(${fill(0)})]`);
  assert.deepEqual([...r], [true, true, false, false]);
});
