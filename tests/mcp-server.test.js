// MCP server, the frontend's half (www/mcp-server.js): the tools it offers, calls and their answers,
// the approval, cancelling, and the turn it shares with the assistant. The transport is tested in Rust (mcp.rs).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const www = path.join(__dirname, "..", "www");
const read = (f) => fs.readFileSync(path.join(www, f), "utf8");

function load() {
  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, crypto,
    localStorage: { getItem: () => null, setItem() {} },
    document: { readyState: "complete", getElementById: () => null, querySelectorAll: () => [], activeElement: null },
    t: (k) => k,
    tf: (k, v) => k + JSON.stringify(v),
    tabs: [], activeTabId: "", expertMode: true, ultimateBasicMode: false, assemblerSyntax: "kick", workingFolder: "",
    toasts: [], results: [],
  };
  ctx.showViceToast = (text) => ctx.toasts.push(text);
  ctx.window = {
    electronAPI: {
      aiChat() {},
      aiGetSettings: async () => ({ provider: "anthropic", models: {}, hasKey: {} }),
      mcpRegister: async (tools, instructions) => { ctx.registered = { tools, instructions }; return { enabled: true, port: 6510, token: "x", running: true, error: "", exe: "C:\\VA\\va.exe" }; },
      mcpResult: async (id, result) => { ctx.results.push({ id, result: JSON.parse(JSON.stringify(result)) }); },
      onMcpCall: async (cb) => { ctx.call = cb; },
      onMcpCancel: async (cb) => { ctx.cancel = cb; },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("ai-agent.js"), ctx);
  vm.runInContext(read("mcp-server.js"), ctx);
  ctx.run = (code) => vm.runInContext(code, ctx);
  return ctx;
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("registers the assistant's tools in MCP form", async () => {
  const app = load();
  await tick();
  const { tools, instructions } = app.registered;
  const names = tools.map((x) => x.name);
  for (const n of ["project_info", "edit_file", "build", "run", "kb_search", "language_guide", "open_project"]) assert.ok(names.includes(n), n);
  assert.equal(new Set(names).size, names.length);
  assert.ok(tools.every((x) => x.inputSchema?.type === "object" && x.description && !x.input_schema));
  const readOnly = (n) => tools.find((x) => x.name === n).annotations.readOnlyHint;
  assert.equal(readOnly("read_file"), true);
  for (const n of ["edit_file", "delete_file", "open_project", "run"]) assert.equal(readOnly(n), false, n);
  // Claude Code cuts the instructions at 2 KB
  assert.ok(Buffer.byteLength(instructions) < 2048, String(Buffer.byteLength(instructions)));
});

test("a call is answered with text, images and errors", async () => {
  const app = load();
  await tick();
  app.run(`_aiRunTool = async (name) => {
    if (name === "run") return { text: "ok", images: [{ media_type: "image/png", data: "AAAA" }] };
    if (name === "lint") throw new Error("no file");
    return "plain"; };`);
  await app.call({ id: "1", name: "run", input: {} });
  await app.call({ id: "2", name: "lint", input: {} });
  await app.call({ id: "3", name: "build", input: {} });
  assert.deepEqual(app.results, [
    { id: "1", result: { content: [{ type: "text", text: "ok" }, { type: "image", data: "AAAA", mimeType: "image/png" }], isError: false } },
    { id: "2", result: { content: [{ type: "text", text: "no file" }], isError: true } },
    { id: "3", result: { content: [{ type: "text", text: "plain" }], isError: false } },
  ]);
});

test("the guide is one language's part of the assistant's prompt", async () => {
  const app = load();
  for (const [lang, head, other] of [["vma", "# VMA", "# UltimateBasic"], ["ub", "# UltimateBasic", "# Oscar64"], ["c", "# Oscar64 C", "# C64 expertise"]]) {
    const g = app.run(`_mcpGuide("${lang}")`);
    assert.ok(g.startsWith(head), g.slice(0, 40));
    assert.ok(!g.includes("\n" + other) && g.length > 800, lang);
  }
});

test("calls and the assistant's tools run one after the other", async () => {
  const app = load();
  await tick();
  app.run(`var log = []; _aiRunTool = async (n) => { log.push("+" + n, !!_aiMcpCall()); await new Promise((r) => setTimeout(r, 10)); log.push("-" + n); return n; };`);
  const a = app.call({ id: "1", name: "a", input: {} });
  const b = app.run(`_aiToolTurn(() => _aiRunTool("b", {}))`);
  const c = app.call({ id: "2", name: "c", input: {} });
  await Promise.all([a, b, c]);
  assert.equal(app.run("log.join()"), "+a,true,-a,+b,false,-b,+c,true,-c");
});

test("a cancelled call writes nothing and is not answered", async () => {
  const app = load();
  await tick();
  // the approval is open: cancelling rejects it
  app.run(`var approved = null; _aiRunTool = async () => {
    const call = _mcp.call;
    approved = await new Promise((r) => { call.reject = () => r(false); });
    return "done"; };`);
  const running = app.call({ id: "1", name: "edit_file", input: {} });
  const waiting = app.call({ id: "2", name: "edit_file", input: {} });
  await tick();
  app.cancel({ id: "2" });
  app.cancel({ id: "1" });
  await Promise.all([running, waiting]);
  assert.equal(app.run("approved"), false);
  assert.deepEqual(app.results, []);
  // given up before its approval came: rejected without asking
  app.run(`_mcp.call = { name: "edit_file", cancelled: true }; _mcp.autoApprove = true;`);
  assert.equal(await app.run(`_aiConfirmChange({ path: "a.asm" })`), false);
});

test("accept all is the MCP clients' own and shows a toast", async () => {
  const app = load();
  app.run(`_mcp.call = { name: "edit_file" }; _mcp.autoApprove = true; _ai.autoApprove = false;`);
  assert.equal(await app.run(`_aiConfirmChange({ path: "a.asm" })`), true);
  assert.match(app.toasts[0], /a\.asm/);
});

test("the client settings start the app's bridge", () => {
  const app = load();
  const s = app.run(`_mcpSnippets({ exe: "C:\\\\VA\\\\va.exe", port: 6510, token: "abc" })`);
  assert.equal(s["mcp-claude-code"], 'claude mcp add --scope user visual-assembler -- "C:\\VA\\va.exe" --mcp');
  assert.equal(JSON.parse(s["mcp-json"]).mcpServers["visual-assembler"].command, "C:\\VA\\va.exe");
  assert.match(s["mcp-http"], /6510\/mcp\nAuthorization: Bearer abc/);
});

test("every MCP text exists in all seven languages, and the page has the elements", () => {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(read("i18n.js") + "\n;globalThis.tr = translations;", ctx);
  const keys = [...read("mcp-server.js").matchAll(/"(mcp[A-Z]\w+)"/g)].map((m) => m[1]).filter((k) => ctx.tr.en[k] !== undefined || !/^mcp(Register|Status|Configure|Result)$/.test(k));
  assert.ok(keys.length >= 12);
  for (const k of [...keys, "mcpApproveAll", "mcpAutoApplied"]) for (const lang of ["hu", "en", "es", "de", "nl", "pl", "it"]) assert.ok(ctx.tr[lang][k], `${lang}.${k}`);
  const html = read("index.html");
  for (const id of [...read("mcp-server.js").matchAll(/_aiEl\("(mcp-[\w-]+)"\)/g)].map((m) => m[1])) assert.ok(html.includes(`id="${id}"`), id);
});
