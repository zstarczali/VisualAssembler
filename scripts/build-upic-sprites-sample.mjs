// samples/upic-balls.bin and samples/upic-balls-code.bin for samples/upic-sprites-demo.asm, and its .vas.
// The balls are compiled sprites: machine code with one store per byte of the ball, no loops, the
// transparent bytes left out. Run it after build-upic-sample.mjs or a change to the .asm.
//
// upic-balls-code.bin ($C000): JMP draw (even x), JMP draw (odd x), JMP restore, then the bytes saved
// per ball, the first row of the first column, the text colours (light, dark), then the code.
// upic-balls.bin ($1B00): the ball's bytes for 4 colours x 2 shifts, in the order the code reads them.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../samples");
const pic = fs.readFileSync(path.join(dir, "upic-demo.bin"));
const pal = Array.from({ length: 16 }, (_, i) => [...pic.subarray(200 + i * 3, 203 + i * 3)]);
const nearest = (c) => pal.map((p, i) => [p.reduce((s, v, k) => s + (v - c[k]) ** 2, 0), i]).sort((a, b) => a[0] - b[0])[0][1];
const luma = (i) => pal[i][0] * 0.3 + pal[i][1] * 0.59 + pal[i][2] * 0.11;
const byLuma = [...pal.keys()].sort((a, b) => luma(a) - luma(b));
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const COLOURS = [[255, 120, 60], [110, 200, 220], [255, 235, 150], [190, 80, 90]];
const SCR = 0x03, SV = 0x05, DP = 0x07, CODE = 0xC000, DATA_MAX = 0x500;

// the ball, 16 x 16 pixels: colour index per pixel and colour, or -1
const ball = COLOURS.map((c) => Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, (_, x) => {
  const dx = (x - 7.5) / 8, dy = (y - 7.5) / 8, d = dx * dx + dy * dy;
  if (d > 1) return -1;
  if (d > 0.82) return nearest([10, 8, 30]);
  const light = Math.max(0, -dx * 0.5 - dy * 0.6 + Math.sqrt(1 - d) * 0.65);
  const shine = Math.max(0, light - 0.88) * 900, dither = (BAYER[(y & 3) * 4 + (x & 3)] - 7.5) * 2.5;
  return nearest(c.map((v) => Math.min(255, v * (0.25 + light * 0.95) + shine + dither)));
})));

// bytes per shift: column (x + s) >> 1, the left pixel in the low nibble
const bytes = [0, 1].map((s) => {
  const m = new Map();
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    if (ball[0][y][x] < 0) continue;
    const key = ((x + s) >> 1) * 16 + y, hi = (x + s) & 1;
    const b = m.get(key) || { mask: 0xFF, data: [0, 0, 0, 0] };
    b.mask &= hi ? 0x0F : 0xF0;
    ball.forEach((p, n) => { b.data[n] |= p[y][x] << (hi * 4); });
    m.set(key, b);
  }
  return m;
});
// the bytes of both shifts, column by column; a column's rows are one run, so index = K + row - R
const cols = [];
for (let c = 0; c < 9; c++) {
  const rows = [...Array(16).keys()].filter((r) => bytes[0].has(c * 16 + r) || bytes[1].has(c * 16 + r));
  if (!rows.length) continue;
  if (rows.at(-1) - rows[0] + 1 !== rows.length) throw new Error(`column ${c} is not one run`);
  cols.push({ c, r: rows[0], n: rows.length });
}
let size = 0;
for (const col of cols) { col.k = size; size += col.n; }
if (cols[0].c !== 0 || cols.some((col, i) => col.c !== i) || size > 128) throw new Error(`layout: ${size} bytes`);

const code = [];
const at = () => CODE + code.length;
const nextColumn = (i) => {
  const d = 256 + (cols[i].r - cols[i].k) - (cols[i - 1].r - cols[i - 1].k);
  code.push(0xA5, SCR, 0x18, 0x69, d & 255, 0x85, SCR, 0xA5, SCR + 1, 0x69, d >> 8, 0x85, SCR + 1);
};
const entries = [];
for (const s of [0, 1]) {
  entries.push(at());
  cols.forEach((col, i) => {
    if (i) nextColumn(i);
    for (let r = col.r; r < col.r + col.n; r++) {
      code.push(0xA0, col.k + r - col.r, 0xB1, SCR, 0x91, SV);
      const b = bytes[s].get(col.c * 16 + r);
      if (!b) continue;
      if (b.mask) code.push(0x29, b.mask, 0x11, DP, 0x91, SCR);
      else code.push(0xB1, DP, 0x91, SCR);
    }
  });
  code.push(0x60);
}
entries.push(at());
cols.forEach((col, i) => {
  if (i) nextColumn(i);
  for (let k = col.k; k < col.k + col.n; k++) code.push(0xA0, k, 0xB1, SV, 0x91, SCR);
});
code.push(0x60);
const HEADER = 13;
const head = entries.flatMap((e) => [0x4C, (e + HEADER) & 255, (e + HEADER) >> 8]);
head.push(size, cols[0].r, byLuma[15], byLuma[0]);
const codeBin = Buffer.from([...head, ...code]);
if (codeBin.length > 0xE00) throw new Error(`code: ${codeBin.length} bytes`);

// data: colour n, shift s at (n * 2 + s) * size; 0 where that shift has no byte
const data = Buffer.alloc(8 * size);
for (let n = 0; n < 4; n++) for (const s of [0, 1]) for (const col of cols) for (let r = col.r; r < col.r + col.n; r++) {
  const b = bytes[s].get(col.c * 16 + r);
  data[(n * 2 + s) * size + col.k + r - col.r] = b ? b.data[n] : 0;
}
if (data.length > DATA_MAX) throw new Error(`data: ${data.length} bytes`);

fs.writeFileSync(path.join(dir, "upic-balls-code.bin"), codeBin);
fs.writeFileSync(path.join(dir, "upic-balls.bin"), data);
const expertText = fs.readFileSync(path.join(dir, "upic-sprites-demo.asm"), "utf8").replace(/\r\n/g, "\n");
fs.writeFileSync(path.join(dir, "upic-sprites-demo.vas"), JSON.stringify({ app: "c64-visual-assembler", version: 1, useExpertTextProgram: true, expertText }, null, 2) + "\n");
console.log(`saved per ball ${size}, code ${codeBin.length}, data ${data.length}`);
