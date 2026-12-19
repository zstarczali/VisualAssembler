// A 6502 at 64 MHz with a cycle clock and the raster line, CIA 2 timer A and the command interface that
// the UPIC code reads: which colour reaches $D020 at which cycle of which line.
const assert = require("node:assert/strict");
const loadApp = require("./load-app");
const { loadPrg, labelOf } = require("./vma-cli");
const { cpu } = require("../mini6502");

const app = loadApp();
const CYC = Array.from(app.run("_OP_CYCLES")), PENALTY = new Set(Array.from(app.run("_OP_PAGE_PENALTY")));
const FIRST = 1055;   // the end of the first pixel's write, in cycles after $D012 shows the line

// 64 MHz with a cycle clock; records the $D020 writes
function upicMachine(build, line, lines, mhz = 64) {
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
  return { c, mem, uci, at, run, frame(phase, from = at("one"), to = at("shown")) { now = line * 10 + phase; rec = []; run(from, to); const r = rec; rec = null; return r; } };
}

// Every one of the 200 x 320 pixels in its own 8 cycles, the border colour after each row.
function checkFrame(writes, pix, border, shift = 0) {
  assert.equal(writes.length, 200 * 321);
  for (let i = 0; i < writes.length; i++) {
    const y = (i / 321) | 0, x = i % 321, [row, cyc, col] = writes[i];
    if (row !== 51 + y || col !== (x === 320 ? border : pix[y * 320 + x])) assert.fail(`row ${y} pixel ${x}: line ${row} colour ${col}`);
    const late = cyc - (FIRST + shift + (x >> 3) * 63 + (x & 7) * 8);
    if (x < 320 && (late > 0 || late < -1)) assert.fail(`row ${y} pixel ${x}: ${late} cycles off`);
  }
}

module.exports = { upicMachine, checkFrame };
