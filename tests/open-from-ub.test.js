// A new assembler tab opened while a .ub file (or another tab) is active: every tab keeps its own content and mode.
const test = require("node:test");
const assert = require("node:assert/strict");
const loadApp = require("./helpers/load-app");

function setup(view = "block") {
  const app = loadApp();
  app.files = {
    "F:/p/a.ub": 'print "A"\n', "F:/p/b.ub": 'print "B"\n',
    "F:/p/one.asm": "* = $C000\nLDA #$01\nRTS\n", "F:/p/two.asm": "* = $C000\nLDX #$02\nRTS\n",
    "F:/p/blk.vas": JSON.stringify({ app: "c64-visual-assembler", program: [{ id: "i", category: "Ugrasok", mnemonic: "NOP", operand: "", addressingMode: "implied" }] }),
  };
  app.electronAPI = {
    readTextFile: async (p) => (p in app.files ? { ok: true, content: app.files[p] } : { ok: false, error: "missing" }),
    loadProjectFile: async (p) => ({ ok: true, project: JSON.parse(app.files[p]), filePath: p }),
    loadSample: async (name) => ({ ok: true, filePath: "", sample: { app: "c64-visual-assembler", program: [{ id: name, category: "Ugrasok", mnemonic: name === "s1" ? "RTS" : "SEI", operand: "", addressingMode: "implied" }] } }),
  };
  app.toasts = [];
  app.run(`showViceToast = (m) => toasts.push(m); renderTabBar = () => {}; renderProgram = () => {}; renderAsmOutput = () => {};
    renderMemoryMap = () => {}; saveUiSettings = () => {};
    setExpertMode(${view === "expert"});
    lastAssemblerEditorMode = "${view}";`);
  return app;
}
const shown = (app) => app.run(`ultimateBasicMode ? "ub:" + ubEditor.value : expertMode ? "asm:" + _expertGetSourceText() : "blk:" + program.map(b => b.mnemonic).join(" ")`);
const activate = (app, name) => { app.run(`_tabActivate(tabs.find(t => t.name === ${JSON.stringify(name)}).id)`); return shown(app); };

for (const view of ["block", "expert"]) {
  test(`asm files opened after a .ub file show their own text (${view} view before)`, async () => {
    const app = setup(view);
    await app.run(`_studioOpenPath("F:/p/a.ub")`);
    assert.match(shown(app), /^ub:print "A"/);
    await app.run(`_studioOpenPath("F:/p/one.asm")`);
    assert.match(shown(app), /^asm:[^]*LDA #\$01/);
    await app.run(`_studioOpenPath("F:/p/b.ub")`);
    await app.run(`_studioOpenPath("F:/p/two.asm")`);
    assert.match(shown(app), /^asm:[^]*LDX #\$02/);
    for (let i = 0; i < 2; i++) {
      assert.match(activate(app, "a.ub"), /^ub:print "A"/);
      assert.match(activate(app, "one.asm"), /^asm:[^]*LDA #\$01/);
      assert.match(activate(app, "b.ub"), /^ub:print "B"/);
      assert.match(activate(app, "two.asm"), /^asm:[^]*LDX #\$02/);
    }
    assert.deepEqual([...app.toasts], []);
    assert.equal(app.run(`tabs.find(t => t.name === "a.ub").program.some(b => b.mnemonic === "LDA")`), false);
  });

  test(`samples opened after a .ub file and after each other (${view} view before)`, async () => {
    const app = setup(view);
    await app.run(`_studioOpenPath("F:/p/a.ub")`);
    await app.run(`loadSampleFromFile("s1")`);
    assert.match(shown(app), view === "expert" ? /^asm:[^]*RTS/ : /^blk:.*RTS/);
    await app.run(`loadSampleFromFile("s2")`);
    assert.match(shown(app), /SEI/);
    assert.match(activate(app, "s1.vas"), /RTS/);
    assert.doesNotMatch(shown(app), /SEI/);
    assert.match(activate(app, "a.ub"), /^ub:print "A"/);
    assert.match(activate(app, "s2.vas"), /SEI/);
    assert.deepEqual([...app.toasts], []);
  });
}

test("a block program opened after a .ub file shows as blocks", async () => {
  const app = setup("block");
  await app.run(`_studioOpenPath("F:/p/a.ub")`);
  await app.run(`_studioOpenPath("F:/p/blk.vas")`);
  assert.match(shown(app), /^blk:.*NOP/);
  assert.match(activate(app, "a.ub"), /^ub:print "A"/);
  assert.match(activate(app, "blk.vas"), /^blk:.*NOP/);
});

test("New assembly file from a .ub tab", async () => {
  const app = setup("block");
  await app.run(`_studioOpenPath("F:/p/a.ub")`);
  app.run(`_studioNewFile("expert")`);
  assert.match(shown(app), /^asm:/);
  assert.match(activate(app, "a.ub"), /^ub:print "A"/);
});
