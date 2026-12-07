const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "..", "www", "app.js"), "utf8").replace(/\r\n/g, "\n");

function fn(name) {
  const start = appJs.indexOf(`function ${name}(`);
  assert.ok(start > 0, `Missing function ${name}`);
  let depth = 0, seen = false;
  for (let i = start; i < appJs.length; i++) {
    if (appJs[i] === "{") { depth++; seen = true; }
    else if (appJs[i] === "}" && seen && --depth === 0) return appJs.slice(start, i + 1);
  }
  throw new Error(name);
}

function load(cols, rows, multi = false, overlay = false) {
  return new Function(`
    const document = { getElementById() { return null; } };
    const _SP_PW = 24, _SP_PH = 21;
    let _SP_W = 24, _SP_H = 21, _spCols = 1, _spRows = 1;
    let _spMulti = ${multi}, _spFrames = null, _spFrame = 0, _spOverlay = ${overlay}, _spOv = null;
    let _spCol = { sprite: 1, bg: 6, mc1: 0, mc2: 11, ov: 0 }, _spFrameCol = [];
    function _spStop() {} function _spPushUndo() {} function _spRender() {} function _spBuildColors() {} function _spFixSlot() {}
    ${fn("_spNewFrame")}
    ${fn("_spFrameColSync")}
    ${fn("_spSprCol")}
    ${fn("_spBinColorTagged")}
    ${fn("_spApplyDims")}
    ${fn("_spFrameBytes")}
    ${fn("_spFrameAllBytes")}
    ${fn("_spBinBytes")}
    ${fn("_spImportBin")}
    _spApplyDims(${cols}, ${rows});
    return {
      W: _SP_W, H: _SP_H,
      frame() { return new Uint8Array(_SP_W * _SP_H); },
      all(f, ov) { _spFrames = [f]; _spOv = [ov || this.frame()]; _spFrameColSync(); return _spFrameAllBytes(0); },
      frames(list, cols) { _spFrames = list; _spOv = list.map(() => this.frame()); _spFrameCol = cols.slice(0);
        const parts = list.map((_, i) => _spFrameAllBytes(i)), out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0; parts.forEach((p) => { out.set(p, o); o += p.length; }); return out; },
      colors() { return _spFrameCol.slice(0); },
      col() { return _spCol; },
      multi() { return _spMulti; },
      part: _spFrameBytes,
      load(bytes) { _spImportBin(bytes); return _spFrames; },
      save(list, cols, current) { _spFrames = list; _spOv = list.map(() => this.frame()); _spFrameCol = cols.slice(0); _spFrame = current; return _spBinBytes(); },
      overlays() { return _spOv; }
    };
  `)();
}

test("a 2×2 metasprite is a 48×42 picture split into four sprites", () => {
  const m = load(2, 2);
  assert.deepEqual([m.W, m.H], [48, 42]);
  const f = m.frame();
  f[0] = 1;                 // sprite 1, top left pixel → byte 0 bit 7
  f[47] = 1;                // sprite 2, top right pixel → byte 2 bit 0
  f[21 * 48 + 0] = 1;       // sprite 3, its first row
  f[41 * 48 + 47] = 1;      // sprite 4, its last pixel → byte 62 bit 0
  const all = m.all(f);
  assert.equal(all.length, 4 * 64);
  assert.equal(all[0], 0x80);
  assert.equal(all[64 + 2], 0x01);
  assert.equal(all[128 + 0], 0x80);
  assert.equal(all[192 + 62], 0x01);
  // nothing else is set but the colour byte (the 64th) of each sprite
  assert.equal(all.reduce((s, b, i) => s + (b && i % 64 !== 63 ? 1 : 0), 0), 4);
  assert.deepEqual([all[63], all[127], all[191], all[255]], [1, 1, 1, 1]);
});

test("multicolor parts keep the 2-bit pairs", () => {
  const m = load(2, 1, true);
  const f = m.frame();
  f[24] = 3; f[25] = 3;     // sprite 2, first multicolor pixel = %11
  assert.equal(m.part(f, 1, 0)[0], 0xC0);
  assert.equal(m.part(f, 0, 0)[0], 0x00);
});

test(".bin round trip: frames × sprites, 64 bytes each", () => {
  const m = load(1, 2);
  const a = m.frame(), b = m.frame();
  a[0] = 1; a[20 * 24 + 23] = 1; a[21 * 24 + 5] = 1;   // both sprites of frame 1
  b[41 * 24 + 0] = 1;                                    // the lower sprite of frame 2
  const bin = new Uint8Array(2 * 128);
  bin.set(m.all(a), 0); bin.set(m.all(b), 128);
  const frames = m.load(bin);
  assert.equal(frames.length, 2);
  assert.deepEqual(Array.from(frames[0]), Array.from(a));
  assert.deepEqual(Array.from(frames[1]), Array.from(b));
});

test("a single sprite still exports and loads 64 bytes per frame", () => {
  const m = load(1, 1);
  const f = m.frame();
  f[0] = 1; f[23] = 1;
  const all = m.all(f);
  assert.equal(all.length, 64);
  assert.deepEqual([all[0], all[2]], [0x80, 0x01]);
  assert.deepEqual(Array.from(m.load(all)[0]), Array.from(f));
});

test("the hi-res overlay follows the body's sprites in the .bin and loads back", () => {
  const m = load(1, 1, true, true);
  const body = m.frame(), ov = m.frame();
  body[0] = 2; body[1] = 2;             // multicolor %10 in the first pixel pair
  ov[1] = 1; ov[20 * 24 + 23] = 1;      // hi-res outline pixels
  const all = m.all(body, ov);
  assert.equal(all.length, 128);
  assert.equal(all[0], 0x80);           // body: %10 at the top
  assert.equal(all[64], 0x40);          // overlay: second pixel, hi-res
  assert.equal(all[64 + 62], 0x01);
  const frames = m.load(all);
  assert.equal(frames.length, 1);
  assert.deepEqual(Array.from(frames[0]), Array.from(body));
  assert.deepEqual(Array.from(m.overlays()[0]), Array.from(ov));
});

test("the 64th byte of every sprite carries the frame colour and the multicolor flag", () => {
  const m = load(1, 1, true);
  const bin = m.frames([m.frame(), m.frame(), m.frame()], [2, 7, 0]);
  assert.deepEqual([bin[63], bin[127], bin[191]], [0x82, 0x87, 0x80]);
  const back = load(1, 1, false);
  back.load(bin);
  assert.deepEqual(back.colors(), [2, 7, 0]);
  assert.equal(back.multi(), true, "the multicolor flag switches the mode");
});

test("a .bin without colour bytes keeps the current sprite colour", () => {
  const m = load(1, 1);
  m.col().sprite = 5;
  m.load(new Uint8Array(128));
  assert.deepEqual(m.colors(), [5, 5]);
  assert.equal(m.multi(), false);
});

test("the overlay sprites carry the overlay colour", () => {
  const m = load(1, 1, false, true);
  m.col().ov = 9;
  const bin = m.frames([m.frame()], [3]);
  assert.deepEqual([bin[63], bin[127]], [3, 9]);
});

test("Save .bin writes every frame, whichever is current, and Load brings them all back", () => {
  const m = load(1, 1);
  const a = m.frame(), b = m.frame();
  a[0] = 1; b[23] = 1;
  const bytes = m.save([a, b], [2, 5], 1);
  assert.equal(bytes.length, 128);
  assert.deepEqual([bytes[0], bytes[63], bytes[64 + 2], bytes[127]], [0x80, 2, 0x01, 5]);
  const back = m.load(bytes);
  assert.equal(back.length, 2);
  assert.equal(back[0][0], 1);
  assert.equal(back[1][23], 1);
  assert.deepEqual(m.colors(), [2, 5]);
});
