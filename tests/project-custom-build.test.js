// Project settings → Own build: Run runs the project's command (build.bat) in its folder and starts
// its output file; a .crt goes to the run modes as a cartridge (_projCustomBuild, _runCanStartCrt).
const test = require("node:test");
const assert = require("node:assert/strict");
const loadApp = require("./helpers/load-app");

function setup({ ok = true, output = "OK", bytes = [0x43, 0x36, 0x34], confirm = true } = {}) {
  const app = loadApp();
  app.__cfg = { ok, output, bytes, confirm };
  app.run(`(() => {
    localStorage.removeItem("c64va-proj-build-allowed");
    globalThis.__log = [];
    _expertProjectData = { name: "g", _projPath: "F:/G/c64/g.proj", startupFile: "main.asm",
      files: [{ type: "file", name: "main.asm", path: "main.asm" }], buildCommand: "build.bat", buildOutput: "../build/g.crt" };
    tabs.length = 0;
    tabs.push({ id: "m", filePath: "F:/G/c64/main.asm", expertText: "" });
    activeTabId = "m";
    _showConfirm = async (msg) => { __log.push("confirm"); return __cfg.confirm; };
    _expertSaveProjectTabs = async () => { __log.push("save"); };
    showWorkProgress = async () => {}; hideWorkProgress = () => {};
    window.electronAPI = {
      runProjectBuild: async (dir, cmd) => { __log.push("run " + dir + " " + cmd); return { ok: __cfg.ok, code: __cfg.ok ? 0 : 1, output: __cfg.output }; },
      readBinFile: async (p) => { __log.push("read " + p); return { ok: true, bytes: __cfg.bytes }; }
    };
  })()`);
  return app;
}

test("the project's fields go into the .proj and come back", () => {
  const app = setup();
  const f = app.run(`_projKickFields({ buildCommand: " build.bat ", buildOutput: "../build/g.crt" })`);
  assert.deepEqual({ ...f }, { buildCommand: "build.bat", buildOutput: "../build/g.crt" });
  assert.deepEqual({ ...app.run(`_projKickFields({ buildCommand: "  " })`) }, {});
});

test("Run: asked once, the files saved, the command run in the project folder, the .crt read", async () => {
  const app = setup();
  assert.equal(app.run("_projCustomBuildActive()"), true);
  const r = await app.run("buildRunPrgForCurrentMode({ run: true })");
  assert.equal(r.ok, true);
  assert.equal(r.crt, true);
  assert.deepEqual(Array.from(r.bytes), [0x43, 0x36, 0x34]);
  assert.deepEqual([...app.run("__log")], ["confirm", "save", "run F:/G/c64 build.bat", "read F:/G/build/g.crt"]);
  app.run("__log.length = 0");
  await app.run("buildRunPrgForCurrentMode({ run: true })");
  assert.equal(app.run("__log").includes("confirm"), false);
  // a changed command is asked again
  app.run(`_expertProjectData.buildCommand = "make"`);
  await app.run("buildRunPrgForCurrentMode({ run: true })");
  assert.equal(app.run("__log").includes("confirm"), true);
});

test("declined: nothing runs; failed: the code and the script's last lines", async () => {
  let app = setup({ confirm: false });
  const r = await app.run("buildRunPrgForCurrentMode({ run: true })");
  assert.equal(r.ok, false);
  assert.equal(app.run("__log").some((l) => l.startsWith("run")), false);
  app = setup({ ok: false, output: "line 1\nTraceback\nBUILD FAILED" });
  const f = await app.run("buildRunPrgForCurrentMode({ run: true })");
  assert.equal(f.ok, false);
  assert.deepEqual([...f.errors].slice(1), ["line 1", "Traceback", "BUILD FAILED"]);
});

test("without a command, outside the project, or for a save: the usual build", () => {
  const app = setup();
  app.run(`_expertProjectData.buildCommand = ""`);
  assert.equal(app.run("_projCustomBuildActive()"), false);
  app.run(`_expertProjectData.buildCommand = "build.bat"; tabs[0].filePath = "F:/other/x.asm"`);
  assert.equal(app.run("_projCustomBuildActive()"), false);
  assert.equal(app.run("_runCanStartCrt({ crt: false })"), true);
});
