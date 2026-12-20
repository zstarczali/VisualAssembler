// A project file the startup file includes (scene.asm of main.asm): the editor's live check analyses
// the startup file with the open texts in place of the files, so the labels of the other files are
// known; only the editor's file's own lines, errors and cycles show (_vmaProjectHostInput).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const loadApp = require("./helpers/load-app");
const { useVmaCli, vmaTest } = require("./helpers/vma-cli");

const MAIN = `* = $0801
.include "vars.asm"
    JSR scene_init
    RTS
.include "scene.asm"
`;
const VARS = `.const BORDER = $D020
counter = $FB
`;

function setup(sceneText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "va-proj-inc-")).replace(/\\/g, "/");
  fs.writeFileSync(`${dir}/main.asm`, MAIN);
  fs.writeFileSync(`${dir}/vars.asm`, VARS);
  fs.writeFileSync(`${dir}/scene.asm`, "scene_init:\n    RTS\n");
  const app = useVmaCli(loadApp());
  app.__dir = dir;
  app.__scene = sceneText;
  app.__main = MAIN;
  app.run(`(() => {
    _expertProjectData = { name: "p", _projPath: __dir + "/p.proj", startupFile: "main.asm",
      files: ["main.asm", "vars.asm", "scene.asm"].map((n) => ({ type: "file", name: n, path: n })) };
    tabs.length = 0;
    tabs.push({ id: "m", filePath: __dir + "/main.asm", expertText: __main },
      { id: "v", filePath: __dir + "/vars.asm", expertText: ${JSON.stringify(VARS)} },
      { id: "s", filePath: __dir + "/scene.asm" });
    activeTabId = "s";
    expertMode = true;
    expertEditor.value = __scene;
  })()`);
  return app;
}

const analyse = (app, project = true) => app.run(`_vmaLiveNow(_vmaEditorInput(null, { project: ${project} }))`);

vmaTest("an included file is checked in its project: no errors for the other files' labels", async () => {
  const scene = "scene_init:\n    LDA #$02\n    STA BORDER\n    INC counter\n    RTS\n";
  const app = setup(scene);
  // alone: BORDER is not known
  assert.equal((await analyse(app, false)).errors.length > 0, true);
  const vma = await analyse(app);
  assert.deepEqual(vma.errors, []);
  // the editor's text (not the saved one), on the editor's lines
  const own = vma.lines.filter((l) => l.sourceLine !== undefined && l.kind === "instr").map((l) => [l.sourceLine, l.mnem]);
  assert.deepEqual(own, [[1, "LDA"], [2, "STA"], [3, "INC"], [4, "RTS"]]);
  assert.equal(vma.lines.filter((l) => l.sourceLine !== undefined).every((l) => !l.file), true);
});

vmaTest("an error in the included file shows on its own line", async () => {
  const app = setup("scene_init:\n    LDA #$02\n    STA nowhere_label\n    RTS\n");
  const vma = await analyse(app);
  assert.equal(vma.errors.length >= 1, true);
  assert.deepEqual(vma.errors.map((e) => e.sourceLine), [2]);
});

test("a project file nobody includes, and the startup file itself, are checked alone", () => {
  const app = setup("x: RTS\n");
  app.run(`tabs[0].expertText = "* = $0801\\n RTS\\n"`);
  assert.equal(app.run(`_vmaProjectHostInput(__dir + "/scene.asm")`), null);
  app.run(`tabs[0].expertText = __main`);
  assert.notEqual(app.run(`_vmaProjectHostInput(__dir + "/scene.asm")`), null);
  assert.equal(app.run(`_vmaProjectHostInput(__dir + "/main.asm")`), null);
  const r = app.run(`_vmaProjectHostInput(__dir + "/scene.asm")`);
  assert.deepEqual(Object.keys(r.assets).sort(), ["scene.asm", "vars.asm"]);
});

vmaTest("without a startup file the project file that includes it is the root, for the check and the build", async () => {
  const app = setup("scene_init:\n    LDA #$02\n    STA BORDER\n    RTS\n");
  app.run(`_expertProjectData.startupFile = null`);
  assert.equal(app.run(`_vmaProjectHostInput(__dir + "/scene.asm").sourcePath`), app.__dir + "/main.asm");
  assert.equal(app.run(`_vmaProjectHostInput(__dir + "/vars.asm").sourcePath`), app.__dir + "/main.asm");
  assert.deepEqual((await analyse(app)).errors, []);
  const built = app.run(`_vmaBuildInput()`);
  assert.equal(built.sourcePath, app.__dir + "/main.asm");
  assert.equal(built.hostFile, "");
});

vmaTest("a startup file that does not include the file (a cartridge's boot bank): the file that does", async () => {
  const app = setup("scene_init:\n    LDA #$02\n    STA BORDER\n    RTS\n");
  app.run(`(() => {
    _expertProjectData.files.push({ type: "file", name: "cart.asm", path: "cart.asm" });
    _expertProjectData.startupFile = "cart.asm";
    tabs.push({ id: "c", filePath: __dir + "/cart.asm", expertText: "* = $8000\\nboot: RTS\\n" });
  })()`);
  assert.equal(app.run(`_vmaProjectHostInput(__dir + "/scene.asm").sourcePath`), app.__dir + "/main.asm");
  assert.deepEqual((await analyse(app)).errors, []);
});
