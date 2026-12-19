// samples/upic-demo.{bin,asm,vas}: a computed picture (no outside artwork) and the viewer the Hi-Res
// editor writes. Run it after a change to www/upic.js.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = createRequire(import.meta.url)("../tests/helpers/load-app.js")();
app.run(fs.readFileSync(path.join(root, "www/upic.js"), "utf8"));

// A planet with a ring over a sunset sea, 320×200 true colour; the converter makes 16 colours of it.
const rgba = new Uint8ClampedArray(320 * 200 * 4);
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, k)));
const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) {
  let c = y < 140 ? mix([12, 8, 48], [250, 120, 70], (y / 140) ** 1.8) : mix([210, 90, 80], [10, 14, 60], (y - 140) / 45);
  if (y < 90 && hash(x, y) > 0.9965) c = [255, 250, 220];
  if (y >= 140) {
    const glare = Math.exp(-(((x - 232) / (14 + (y - 140) * 0.9)) ** 2));
    c = mix(c, [255, 220, 130], glare * (0.45 + 0.45 * Math.sin(y * 1.7 + Math.sin(x * 0.11) * 2)));
  }
  const sun = Math.hypot(x - 232, y - 132);
  if (y < 140) c = mix(c, [255, 235, 150], sun < 24 ? 1 : 0.55 * Math.exp(-(sun - 24) / 26));
  const dx = (x - 104) / 52, dy = (y - 72) / 52, d = dx * dx + dy * dy;
  const u = (x - 104) * 0.95 + (y - 72) * 0.31, v = -(x - 104) * 0.31 + (y - 72) * 0.95, ring = Math.hypot(u / 96, v / 20);
  if (d < 1) {
    const light = Math.max(0, (dx * 0.62 + dy * 0.35 + Math.sqrt(1 - d) * 0.7));
    const band = 0.5 + 0.5 * Math.sin(dy * 13 + dx * 3 + Math.sin(dx * 5) * 0.6);
    c = mix([14, 10, 40], mix([60, 130, 190], [180, 235, 225], band), light);
  }
  if (ring > 0.72 && ring < 1 && (d >= 1 || v > 0)) c = mix([120, 90, 130], [245, 215, 190], Math.abs(Math.sin(ring * 34)));
  rgba.set([...c, 255], (y * 320 + x) * 4);
}
app.rgba = rgba;
const bytes = app.run(`(function() {
  const r = _hgPngConvert(rgba, 320, 200, false, { upic: true, upicPalette: "optimal", dither: "fs" });
  return _upicEncode(r.pix, r.colors, 0, true);
})()`);
const asm = app.run('_upicProgramAsm("upic-demo.bin")');
const out = name => path.join(root, "samples", name);
fs.writeFileSync(out("upic-demo.bin"), Buffer.from(bytes));
fs.writeFileSync(out("upic-demo.asm"), asm);
fs.writeFileSync(out("upic-demo.vas"), JSON.stringify({ app: "c64-visual-assembler", version: 1, useExpertTextProgram: true, expertText: asm }, null, 2) + "\n");
