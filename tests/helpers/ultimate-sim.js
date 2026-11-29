// A C64 (Ultimate) around the 6502 model's RAM: a clock that every memory access moves on, about 75
// accesses a raster line at 1 MHz (mini6502 reads 3 bytes an instruction: DEX / BNE = 6 accesses in
// 5 cycles) and ten times as many when the turbo runs; $D012 and bit 7 of
// $D011 come from it (312 PAL lines). $D031 reads back what was written when the turbo registers are
// on, else $FF. registers: an Ultimate with Turbo Control on; turbo: a speed in $D031 runs (false =
// the firmware never lets it, as on a machine that stays at 1 MHz). extra: address -> value read;
// onWrite(address, value): called for every write (return true to keep it out of the RAM).
function ultimate(ram, { registers = true, turbo = true, extra = {}, onWrite = null } = {}) {
  let d031 = 0, pos = 0;
  const fast = () => registers && turbo && (d031 & 0x0F) !== 0;
  const tick = () => { pos += 1 / (fast() ? 750 : 75); };
  const line = () => Math.floor(pos) % 312;
  const sim = new Proxy(ram, {
    get: (t, k) => {
      if (typeof k !== "string") return t[k];
      const a = Number(k);
      if (Number.isNaN(a)) return t[k];
      tick();
      if (k in extra) return extra[k];
      if (a === 0xD031) return registers ? d031 : 0xFF;
      if (a === 0xD012) return line() & 0xFF;
      if (a === 0xD011) return (t[k] & 0x7F) | (line() > 255 ? 0x80 : 0);
      return t[k];
    },
    set: (t, k, v) => {
      const a = Number(k);
      tick();
      if (onWrite && onWrite(a, v)) return true;
      if (a === 0xD031) d031 = v;
      else t[k] = v;
      return true;
    },
  });
  return { mem: sim, d031: () => d031, reset: () => { pos = 0; } };
}

module.exports = { ultimate };
