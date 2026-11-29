// D64 / D71 / D81 geometry, BAM and the directory art model (read, write, listing line).
// The fixtures are VICE c1541 images: format "dirart,va" + one PRG "test" (5 bytes).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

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
function block(marker, endMarker) {
  const start = appJs.indexOf(marker);
  assert.ok(start > 0, `Missing ${marker}`);
  const end = appJs.indexOf(endMarker, start);
  return appJs.slice(start, end + endMarker.length);
}

const FNS = ["_diskKindOf", "_diskGeom", "_d64BlockTrackCount", "_d64BlockOffset", "_diskBamEntry", "_d64ParseBam",
  "_diskBlocksFree", "_diskBamAllocate", "_d64WalkDirectoryChain", "_petsciiToScreen", "_petsciiPrintable",
  "_petsciiFromKey", "_besciiChar", "_dirArtRead", "_dirArtWrite", "_dirArtNewEntry", "_dirArtLine",
  "_dirArtNameOf", "_dirArtSetName", "_dirArtShape", "_dirArtApplyCells", "_dirArtBlank", "_dirArtCenter",
  "_dirArtRotate", "_dirArtTextLines"];
const api = new Function(`
  ${block("const D64_TRACK_SECTORS = ", "})();")}
  ${block("const _BESCII_UG = [", "];")}
  ${block("const _BESCII_LU = [", "];")}
  ${block("const _DIRART_TYPES = [", "];")}
  ${FNS.map(fn).join("\n")}
  return { ${FNS.join(", ")}, _BESCII_UG, _BESCII_LU };
`)();

const disk = (kind) => Array.from(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "fixtures", "disk", `blank-with-file.${kind}.gz`))));
const text = (codes) => codes.map((c) => String.fromCharCode(c)).join("");

test("geometry: blocks per image and the kind from size or name", () => {
  const blocks = (g) => { let n = 0; for (let t = 1; t <= g.tracks; t++) n += g.spt(t); return n; };
  assert.equal(blocks(api._diskGeom(174848)), 683);
  assert.equal(blocks(api._diskGeom(349696)), 1366);
  assert.equal(blocks(api._diskGeom(819200)), 3200);
  assert.equal(api._diskKindOf(1, "a.D81.editing.tmp"), "d81");
  assert.equal(api._d64BlockTrackCount(196608), 40);
  const g = api._diskGeom(819200);
  assert.equal(api._d64BlockOffset(40, 0, g), 39 * 40 * 256);
});

for (const [kind, free] of [["d64", 663], ["d71", 1327], ["d81", 3159]]) {
  test(`${kind}: BAM free blocks, header and the file entry as c1541 wrote them`, () => {
    const bytes = disk(kind);
    const g = api._diskGeom(bytes.length);
    assert.equal(g.kind, kind);
    assert.equal(api._diskBlocksFree(bytes, g), free);
    const m = api._dirArtRead(bytes);
    assert.equal(text(m.name).replace(/\xA0+$/, ""), "DIRART");
    assert.equal(text(m.id), "VA\xA0" + (kind === "d81" ? "3D" : "2A"));
    assert.equal(m.entries.length, 1);
    assert.equal(text(m.entries[0].slice(5, 9)), "TEST");
    assert.equal(m.entries[0][2], 0x82, "closed PRG");
    const used = api._d64ParseBam(bytes, g);
    const [t, s] = [m.entries[0][3], m.entries[0][4]];
    assert.ok(!used.has(t + ":" + s), "the file's sector is used in the BAM");
  });

  test(`${kind}: art lines past one directory sector take a new sector from the directory track`, () => {
    const bytes = disk(kind);
    const m = api._dirArtRead(bytes);
    const g = m.geom;
    for (let i = 0; i < 11; i++) m.entries.push(api._dirArtNewEntry());
    m.entries[3][5] = 0xC1;                         // a graphics character
    const freeBefore = api._d64ParseBam(bytes, g).size;
    assert.equal(api._dirArtWrite(bytes, m), "");
    assert.equal(api._d64WalkDirectoryChain(bytes, g).size, 2);
    assert.equal(api._d64ParseBam(bytes, g).size, freeBefore - 1, "the new sector is allocated");
    assert.equal(api._diskBlocksFree(bytes, g), free, "only the directory track changed");
    const back = api._dirArtRead(bytes);
    assert.equal(back.entries.length, 12);
    assert.equal(back.entries[3][5], 0xC1);
    // fewer entries again: the freed slots are cleared, the chain stays
    back.entries.length = 2;
    assert.equal(api._dirArtWrite(bytes, back), "");
    assert.equal(api._dirArtRead(bytes).entries.length, 2);
  });
}

test("d64: a full directory track reports dirArtDirFull", () => {
  const bytes = disk("d64");
  const m = api._dirArtRead(bytes);
  for (let i = 0; i < 200; i++) m.entries.push(api._dirArtNewEntry());
  assert.equal(api._dirArtWrite(bytes, m), "dirArtDirFull");
});

test("listing lines: header reversed, name in quotes, $A0 closes the quote", () => {
  const m = api._dirArtRead(disk("d64"));
  const h = api._dirArtLine(m, -1);
  assert.equal(text(h.codes).replace(/\xA0/g, "~"), '0 "DIRART~~~~~~~~~~" VA~2A');
  assert.equal(h.nameAt, 3);
  const e = api._dirArtLine(m, 0);
  assert.equal(text(e.codes).replace(/\xA0/g, "~"), '1    "TEST"~~~~~~~~~~~  PRG');
  assert.equal(e.nameAt, 6);
  const art = api._dirArtNewEntry();
  m.entries.push(art);
  assert.equal(text(api._dirArtLine(m, 1).codes), '0    "                " DEL');
});

test("PETSCII: screen codes, keys and the BESCII tables", () => {
  assert.equal(api._petsciiToScreen(0x41), 0x01);
  assert.equal(api._petsciiToScreen(0x20), 0x20);
  assert.equal(api._petsciiToScreen(0xC1), 0x41);
  assert.equal(api._petsciiToScreen(0xA0), 0x60);
  assert.equal(api._petsciiToScreen(0x12), 0x92, "control codes reversed, as in quote mode");
  assert.equal(api._petsciiFromKey("a", false), 0x41);
  assert.equal(api._petsciiFromKey("a", true), 0xC1);
  assert.equal(api._petsciiFromKey("1", false), 0x31);
  assert.equal(api._petsciiFromKey("ArrowLeft", false), null);
  assert.equal(api._petsciiPrintable().length, 192);
  assert.equal(api._BESCII_UG.length, 128);
  assert.equal(api._BESCII_LU.length, 128);
  assert.deepEqual(api._besciiChar(0x01, false), { ch: "A", rev: false });
  assert.deepEqual(api._besciiChar(0x01, true), { ch: "a", rev: false });
  assert.equal(api._besciiChar(0x81, false).rev, true);
  assert.equal(api._besciiChar(0x40, false).ch, "─", "horizontal line");
});

test("tools: box of PETSCII lines, filled rectangle and a line with the brush", () => {
  const box = api._dirArtShape("rect", { line: 0, pos: 2 }, { line: 2, pos: 5 }, 0x2A);
  const at = (l, p) => (box.find((c) => c.line === l && c.pos === p) || {}).code;
  assert.equal(at(0, 2), 0xB0);
  assert.equal(at(0, 5), 0xAE);
  assert.equal(at(2, 2), 0xAD);
  assert.equal(at(2, 5), 0xBD);
  assert.equal(at(0, 3), 0xC0);
  assert.equal(at(1, 2), 0xDD);
  assert.equal(at(1, 3), undefined, "the inside stays");
  assert.equal(api._dirArtShape("fill", { line: 1, pos: 1 }, { line: 0, pos: 0 }, 0xA6).length, 4);
  const round = api._dirArtShape("round", { line: 0, pos: 0 }, { line: 2, pos: 3 }, 0x2A);
  const rat = (l, p) => (round.find((c) => c.line === l && c.pos === p) || {}).code;
  assert.deepEqual([rat(0, 0), rat(0, 3), rat(2, 0), rat(2, 3)], [0xD5, 0xC9, 0xCA, 0xCB], "rounded corners");
  assert.equal(rat(0, 1), 0xC0);
  assert.equal(rat(1, 0), 0xDD);
  const line = api._dirArtShape("line", { line: 0, pos: 0 }, { line: 2, pos: 4 }, 0x51);
  assert.deepEqual(line[0], { line: 0, pos: 0, code: 0x51 });
  assert.deepEqual(line[line.length - 1], { line: 2, pos: 4, code: 0x51 });
  assert.equal(line.length, 5);
});

test("tools: cells land in the names, outside ones are dropped", () => {
  const m = api._dirArtRead(disk("d64"));
  m.entries.push(api._dirArtNewEntry());
  api._dirArtApplyCells(m, [{ line: -1, pos: 0, code: 0x58 }, { line: 1, pos: 15, code: 0x59 }, { line: 1, pos: 16, code: 1 }, { line: 9, pos: 0, code: 1 }]);
  assert.equal(m.name[0], 0x58);
  assert.equal(m.entries[1][20], 0x59);
  assert.equal(m.entries[1][21], 0, "byte 21 (after the name) untouched");
});

test("tools: center, scroll and text to lines", () => {
  const name = [0x41, 0x42, 0x43, ...new Array(13).fill(0xA0)];
  assert.equal(text(api._dirArtCenter(name)), "      ABC       ");
  assert.equal(text(api._dirArtCenter(new Array(16).fill(0xA0))), " ".repeat(16));
  assert.equal(text(api._dirArtRotate(name, 1)).charCodeAt(0), 0xA0);
  assert.equal(text(api._dirArtRotate(name, -1)).slice(0, 2), "BC");
  const lines = api._dirArtTextLines("Hello\r\nworld 1234567890123456789\n");
  assert.equal(lines.length, 2);
  assert.equal(text(lines[0]), "HELLO");
  assert.equal(lines[1].length, 16);
  const m = api._dirArtRead(disk("d64"));
  api._dirArtSetName(m, 0, api._dirArtCenter(api._dirArtNameOf(m, 0)));
  assert.equal(text(api._dirArtNameOf(m, 0)), "      TEST      ");
});
