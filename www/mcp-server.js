// MCP server, the frontend's half (src-tauri/src/mcp.rs has the transport): Claude Code, Claude Desktop and
// other MCP clients use the AI assistant's tools (ai-agent.js). Off until the user turns it on (Settings → AI).
// The user approves every change here as in the chat, in #mcp-approve-dialog.

const _mcp = {
  status: null,       // mcp_status: {enabled, port, token, running, error, exe}
  calls: new Map(),   // id → {id, name, cancelled, reject} of the calls that wait or run
  call: null,         // the one that runs (_aiToolTurn: one tool at a time, the assistant's included)
  autoApprove: false, // "accept all" until VA closes or the server is turned off
};

const _MCP_INSTRUCTIONS = `Visual Assembler (VA) is a desktop IDE for Commodore 64 development that runs on the user's computer; these tools work in the running app, on the project the user has open.
- Start with project_info: it tells the project folder, its language (VMA, ACME or R65 assembly, UltimateBasic, Oscar64 C) and the open tabs. No project open: open_project or new_project.
- Before you write code read language_guide for the project's language: VMA and UltimateBasic are VA's own and differ from other assemblers and BASICs. kb_search / kb_read have the full manuals and a C64 knowledge base.
- Change the project's files with edit_file / write_file, not with your own file tools: the open editors stay in step, and the user approves each change in VA (a call can take as long as the user needs). Do not repeat a rejected change; ask.
- Then build, fix the errors, and run: it starts the program in VA's built-in C64 and returns a screenshot and the screen text.`;

// Tools only the MCP clients need: the assistant has the guide in its system prompt and works in the open project.
const _MCP_OWN_TOOLS = [
  {
    name: "language_guide",
    description: "The essentials of one of VA's languages: syntax, directives, macros, pitfalls. Read it before you write code in that language. Without language: that of the open project.",
    input_schema: { type: "object", properties: { language: { type: "string", enum: ["vma", "ub", "c"], description: "vma = VA's assembler, ub = UltimateBasic, c = Oscar64 C" } }, additionalProperties: false },
  },
  {
    name: "open_project",
    description: "Open an existing VA project (.proj file) in place of the one open now; the user approves it. Its folder becomes the root of the file tools.",
    input_schema: { type: "object", properties: { path: { type: "string", description: "Absolute path of the .proj file." } }, required: ["path"], additionalProperties: false },
  },
];

const _MCP_GUIDE_HEADS = { vma: "# VMA ", ub: "# UltimateBasic ", c: "# Oscar64 C " };

function _mcpGuide(language) {
  const lang = language || _aiWorkLanguage();
  const head = _MCP_GUIDE_HEADS[lang];
  if (!head) return `There is no guide for ${lang}; VA assembles these sources with the original syntax of that assembler.`;
  const prompt = _aiSystemPrompt();
  const from = prompt.indexOf("\n" + head) + 1;
  const to = prompt.indexOf("\n# ", from);
  return prompt.slice(from, to < 0 ? undefined : to).trim();
}

async function _mcpOpenProject(input) {
  const path = String(input.path || "").trim();
  if (!/^([a-z]:)?[\\/]/i.test(path) || !/\.proj$/i.test(path)) throw new Error("Give the absolute path of a .proj file.");
  const read = await window.electronAPI?.readTextFile?.(path);
  if (!read?.ok) throw new Error(`No such file: ${path}`);
  if (!(await _aiConfirmChange({ path, label: t("mcpOpenProject"), preview: "", text: t("aiNewProjectNote"), size: read.content.length }))) {
    return { text: "The user did not want to open that project.", rejected: true };
  }
  if (!(await _studioOpenProject(path))) throw new Error("The project was not opened.");
  return _aiRunTool("project_info", {});
}

function _mcpRunTool(name, input) {
  if (name === "language_guide") return _mcpGuide(input.language);
  if (name === "open_project") return _mcpOpenProject(input);
  return _aiRunTool(name, input);
}

function _mcpTools() {
  const changes = (n) => _AI_WRITE_TOOLS.has(n) || n === "open_project";
  return [..._MCP_OWN_TOOLS, ..._AI_TOOLS].map((x) => ({
    name: x.name,
    description: x.description,
    inputSchema: x.input_schema,
    annotations: { readOnlyHint: !changes(x.name) && x.name !== "run" && x.name !== "close_c64", openWorldHint: x.name === "generate_image" },
  }));
}

// ── calls ────────────────────────────────────────────────────────────────────

async function _mcpOnCall({ id, name, input }) {
  const call = { id, name, cancelled: false, reject: null };
  _mcp.calls.set(id, call);
  let out, isError = false;
  try {
    out = await _aiToolTurn(async () => {
      if (call.cancelled) return "The call was cancelled.";
      _mcp.call = call;
      try {
        if (!_ai.settings) await _aiLoadSettings();
        return await _mcpRunTool(name, input || {});
      } finally { _mcp.call = null; }
    });
  } catch (e) { out = String(e?.message || e); isError = true; }
  _mcp.calls.delete(id);
  if (call.cancelled) return;
  const res = out && typeof out === "object" ? out : { text: out };
  const content = [{ type: "text", text: String(res.text ?? "") }];
  for (const img of res.images || []) content.push({ type: "image", data: img.data, mimeType: img.media_type });
  await window.electronAPI.mcpResult(id, { content, isError: isError || !!res.isError });
}

// The client gave the call up: its approval must not write anything any more.
function _mcpOnCancel({ id }) {
  const call = _mcp.calls.get(id);
  if (!call) return;
  call.cancelled = true;
  call.reject?.();
}

// The approval card of ai-agent.js in a window of its own, on top of whatever is open.
function _mcpShowApproval(card, call, reject) {
  const dlg = _aiEl("mcp-approve-dialog");
  call.reject = reject;
  _aiEl("mcp-approve-title").textContent = tf("mcpApproveTitle", { tool: call.name });
  _aiEl("mcp-approve-body").replaceChildren(card);
  if (!dlg.open) dlg.showModal();
  card.querySelector(".ai-approve-no")?.focus();
  if (typeof _supportAttention === "function") _supportAttention();
}

function _mcpHideApproval(call) {
  call.reject = null;
  const dlg = _aiEl("mcp-approve-dialog");
  if (dlg?.open) dlg.close();
}

// ── settings (Settings → AI → MCP server) ────────────────────────────────────

// How the clients start the bridge.
function _mcpSnippets(s) {
  return {
    "mcp-claude-code": `claude mcp add --scope user visual-assembler -- "${s.exe}" --mcp`,
    "mcp-json": JSON.stringify({ mcpServers: { "visual-assembler": { command: s.exe, args: ["--mcp"] } } }, null, 2),
    "mcp-http": `http://127.0.0.1:${s.port}/mcp\nAuthorization: Bearer ${s.token}`,
  };
}

function _mcpRender() {
  const s = _mcp.status;
  const box = _aiEl("mcp-enable");
  if (!s || !box) return;
  box.checked = s.enabled;
  if (document.activeElement !== _aiEl("mcp-port")) _aiEl("mcp-port").value = s.port;
  const state = _aiEl("mcp-status");
  state.textContent = s.running ? tf("mcpRunning", { port: s.port }) : s.error ? tf("mcpError", { port: s.port, error: s.error }) : t("mcpOff");
  state.classList.toggle("ai-kb-status--missing", !s.running && !!s.error);
  _aiEl("mcp-clients").hidden = !s.enabled;
  for (const [id, text] of Object.entries(_mcpSnippets(s))) _aiEl(id).textContent = text;
}

async function _mcpConfigure() {
  const enabled = _aiEl("mcp-enable").checked;
  if (!enabled) _mcp.autoApprove = false;
  const port = Math.min(65535, Math.max(1024, Number(_aiEl("mcp-port").value) | 0 || 6510));
  _mcp.status = await window.electronAPI.mcpConfigure(enabled, port);
  _mcpRender();
}

function _mcpApplyTranslations() {
  for (const [id, key] of [["mcp-label", "mcpSection"], ["mcp-enable-label", "mcpEnable"], ["mcp-port-label", "mcpPort"], ["mcp-note", "mcpNote"],
    ["mcp-claude-code-label", "mcpClaudeCode"], ["mcp-json-label", "mcpJson"], ["mcp-http-label", "mcpHttp"]]) {
    const el = _aiEl(id);
    if (el) el.textContent = t(key);
  }
  document.querySelectorAll("[data-mcp-copy]").forEach((b) => { b.textContent = t("aiCopy"); });
  _mcpRender();
}

async function setupMcpServer() {
  const api = window.electronAPI;
  _mcpApplyTranslations();
  if (!api?.mcpRegister) return;
  _aiEl("mcp-enable")?.addEventListener("change", _mcpConfigure);
  _aiEl("mcp-port")?.addEventListener("change", _mcpConfigure);
  _aiEl("hw-settings-tab-ai")?.addEventListener("click", async () => { _mcp.status = await api.mcpStatus(); _mcpRender(); });
  _aiEl("mcp-clients")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mcp-copy]");
    if (!b) return;
    navigator.clipboard?.writeText(_aiEl(b.dataset.mcpCopy).textContent).then(() => {
      b.textContent = t("aiCopied");
      setTimeout(() => { b.textContent = t("aiCopy"); }, 1200);
    }).catch(() => {});
  });
  // Esc = reject
  _aiEl("mcp-approve-dialog")?.addEventListener("cancel", (e) => { e.preventDefault(); _mcp.call?.reject?.(); });
  await api.onMcpCall(_mcpOnCall);
  await api.onMcpCancel(_mcpOnCancel);
  _mcp.status = await api.mcpRegister(_mcpTools(), _MCP_INSTRUCTIONS);
  _mcpRender();
}

globalThis._mcpApplyTranslations = _mcpApplyTranslations;

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setupMcpServer);
else setupMcpServer();
