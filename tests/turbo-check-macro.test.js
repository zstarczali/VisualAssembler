// .turbo_check (TURBO_CHECK): are the Ultimate turbo registers on, and does the speed in $D031 run?
const test = require("node:test");
const assert = require("node:assert/strict");
const loadApp = require("./helpers/load-app");
const { compileText, vmaTest } = require("./helpers/vma-cli");
const { cpu } = require("./mini6502");
const { ultimate: sim } = require("./helpers/ultimate-sim");

const app = loadApp();
const run = (code) => JSON.parse(JSON.stringify(app.run(code)));

test("TURBO_CHECK: in the macro library (the palette and its search), with a description in every language", () => {
  const item = run(`Object.values(mnemonicLibrary).flat().find((i) => i.mnemonic === "TURBO_CHECK")`);
  assert.ok(item, "in mnemonicLibrary");
  assert.equal(item.isTurboCheckMacro, true);
  assert.match(item.description, /Ultimate/);
  for (const lang of ["en", "es", "de", "nl", "pl", "it"]) {
    const text = run(`translations[${JSON.stringify(lang)}].mnemonicDescriptions.TURBO_CHECK`);
    assert.match(text || "", /Ultimate/, `${lang} description`);
  }
  for (const lang of ["hu", "en", "es", "de", "nl", "pl", "it"]) {
    assert.ok(run(`translations[${JSON.stringify(lang)}].turboCheckPreview`), `${lang} preview`);
  }
});

test("TURBO_CHECK: Expert text -> block -> Expert text", () => {
  const blocks = run(`parseExpertText(".turbo_check")`);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].mnemonic, "TURBO_CHECK");
  assert.equal(blocks[0].isTurboCheckMacro, true);
  assert.equal(run(`_blockToExpertLine(parseExpertText(".TURBO_CHECK")[0])`), ".turbo_check");
});

// The bytes of the Rust VMA in the 6502 model as a C64 (tests/helpers/ultimate-sim.js). ultimate:
// the turbo registers are on; fast: the speed set in $D031 runs (else the CPU stays at 1 MHz).
function check({ ultimate, fast = true, speed = 0x8D }) {
  const r = compileText(`* = $C000\n    CLI\n    LDA #${"$" + speed.toString(16)}\n    STA $D031\n.turbo_check\n    PHP\n    STA $02\n    STX $03\n    PLA\n    STA $04\n    RTS\n`, { basicStub: false });
  if (!r.ok) throw new Error(r.error);
  const ram = new Uint8Array(0x10000);
  const bytes = Array.from(r.bytes);
  ram.set(bytes.slice(2), bytes[0] | (bytes[1] << 8));
  const machine = sim(ram, { registers: ultimate, turbo: fast });
  const c = cpu(machine.mem);
  c.call(0xC000, 20000000);
  return { a: ram[0x02], z: (ram[0x04] >> 1) & 1, i: (ram[0x04] >> 2) & 1, d031: machine.d031() };
}

vmaTest("TURBO_CHECK: 83 bytes, A / Z say whether the turbo runs, $D031 and the I flag come back", () => {
  const r = compileText("* = $C000\n.turbo_check\n", { basicStub: false });
  assert.equal(r.bytes.length - 2, 83);

  const ok = check({ ultimate: true });
  assert.deepEqual([ok.a, ok.z], [1, 0], "the turbo runs: A = 1, Z = 0");
  assert.equal(ok.d031, 0x8D, "the speed set before is back in $D031");
  assert.equal(ok.i, 0, "the I flag as it was (CLI before)");

  const none = check({ ultimate: false });
  assert.deepEqual([none.a, none.z], [0, 1], "no turbo registers: A = 0, Z = 1");

  const slow = check({ ultimate: true, fast: false });
  assert.deepEqual([slow.a, slow.z], [0, 1], "registers, but no speed in 250 frames: A = 0, Z = 1");

  const oneMhz = check({ ultimate: true, fast: false, speed: 0x00 });
  assert.deepEqual([oneMhz.a, oneMhz.z], [1, 0], "1 MHz set: only the registers are checked");
});
