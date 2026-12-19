#!/usr/bin/env node
// Copies the C64 Assembly Expert knowledge base (text only) into knowledge/ for the AI assistant,
// plus the language material of VA's other languages under knowledge/languages/:
//   vma/            the VMA manual and VA's assembly templates
//   ultimatebasic/  the UltimateBasic manual, its examples and VA's UB templates
//   oscar64/        the Oscar64 C help, the library headers (tools/oscar64/include) and VA's C templates
// Usage: node scripts/build-knowledge.mjs [--from <C64AssemblyExpert checkout>] [--ub <UltimateBasic checkout>] [--vma <VMA checkout>]
// Without --from (or the C64_EXPERT_DIR env) the pinned commit is cloned. UltimateBasic / VMA: --ub / --vma
// (UB_DIR / VMA_DIR), else ../UltimateBasic / ../VMA next to the VA repository, else the commit in
// src-tauri/Cargo.lock (cargo's checkout, else cloned).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/zstarczali/C64AssemblyExpert.git";
const REV = "fd6c9c717c5bd4b988bf093e0c7acd9b2be99465";
const SKIP_FILES = new Set(["page_ids.txt", "failed_pages.txt"]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : "");
const fromArg = argOf("--from") || process.env.C64_EXPERT_DIR || "";
const ubArg = argOf("--ub") || process.env.UB_DIR || "";
const vmaArg = argOf("--vma") || process.env.VMA_DIR || "";
const out = path.join(root, "knowledge");

function clone(repo, rev) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "va-knowledge-"));
  const run = (a) => execFileSync("git", a, { cwd: work, stdio: "inherit" });
  run(["init", "-q"]);
  run(["remote", "add", "origin", repo]);
  run(["fetch", "-q", "--depth", "1", "origin", rev]);
  run(["checkout", "-q", "FETCH_HEAD"]);
  return work;
}

function source() {
  if (fromArg) return { dir: path.resolve(fromArg), rev: "local" };
  return { dir: clone(REPO, REV), rev: REV };
}

// A git dependency of src-tauri: the given folder, the sibling checkout next to the VA repository
// (../UltimateBasic, ../VMA: the manuals being written), cargo's checkout of the commit Cargo.lock
// builds, or a clone of it.
function depSource(crate, explicit, sibling, needFile) {
  if (explicit) return { dir: path.resolve(explicit), rev: "local" };
  const near = path.resolve(root, "..", sibling);
  if (fs.existsSync(path.join(near, needFile))) return { dir: near, rev: `local ../${sibling}` };
  const lock = fs.readFileSync(path.join(root, "src-tauri", "Cargo.lock"), "utf8");
  const m = lock.match(new RegExp(`name = "${crate}"\\nversion = "[^"]*"\\nsource = "git\\+([^?#"]+)[^#"]*#([0-9a-f]+)"`));
  if (!m) return null;
  const [, repo, rev] = m;
  const prefix = path.basename(repo, ".git").toLowerCase() + "-";
  const checkouts = path.join(process.env.CARGO_HOME || path.join(os.homedir(), ".cargo"), "git", "checkouts");
  try {
    for (const d of fs.readdirSync(checkouts).filter((n) => n.toLowerCase().startsWith(prefix))) {
      for (const r of fs.readdirSync(path.join(checkouts, d))) {
        const dir = path.join(checkouts, d, r);
        if (rev.startsWith(r) && fs.existsSync(path.join(dir, needFile))) return { dir, rev };
      }
    }
  } catch (_) {}
  try { return { dir: clone(repo, rev), rev }; } catch (e) { console.warn(`${crate}: ${e.message}`); return null; }
}

// A source file as Markdown (the knowledge base reads .md / .txt): a title and the file in a code fence.
function asMarkdown(title, lang, text) {
  return `# ${title}\n\n\`\`\`${lang}\n${text.replace(/\r\n/g, "\n").trimEnd()}\n\`\`\`\n`;
}

function writeOut(rel, text, stats) {
  const dst = path.join(out, path.dirname(rel), safeName(path.basename(rel)));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, text);
  stats.files++;
  stats.bytes += Buffer.byteLength(text);
}

function listFiles(dir, test, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(p, test, base);
    return e.isFile() && test(e.name) ? [path.relative(base, p).replace(/\\/g, "/")] : [];
  }).sort();
}

function languages(stats) {
  const lines = ["", "---", "", "## LANGUAGES OF VISUAL ASSEMBLER (VMA, UltimateBasic, Oscar64 C)", ""];
  const ub = depSource("ultimate-basic", ubArg, "UltimateBasic", "MANUAL.md");
  if (ub && fs.existsSync(path.join(ub.dir, "MANUAL.md"))) {
    writeOut("languages/ultimatebasic/MANUAL.md", fs.readFileSync(path.join(ub.dir, "MANUAL.md"), "utf8"), stats);
    const ex = listFiles(path.join(ub.dir, "examples"), (n) => n.toLowerCase().endsWith(".ub"));
    for (const f of ex) writeOut(`languages/ultimatebasic/examples/${f}.md`, asMarkdown(`UltimateBasic example: ${f}`, "basic", fs.readFileSync(path.join(ub.dir, "examples", f), "utf8")), stats);
    const tpl = listFiles(path.join(root, "templates"), (n) => n.toLowerCase().endsWith(".ub"));
    for (const f of tpl) writeOut(`languages/ultimatebasic/templates/${f}.md`, asMarkdown(`UltimateBasic template (VA): ${f}`, "basic", fs.readFileSync(path.join(root, "templates", f), "utf8")), stats);
    lines.push(
      "### UltimateBasic (compiled BASIC dialect of VA, .ub)",
      "- **Manual:** `knowledge/languages/ultimatebasic/MANUAL.md` (the whole language: types, dim, sub / fn, sprites, bitmap, sound, tune, map, irq, asm { }, data, disk)",
      `- **Examples:** \`knowledge/languages/ultimatebasic/examples/\` (${ex.length} working programs), VA templates: \`knowledge/languages/ultimatebasic/templates/\``,
      "- **Use when:** writing or fixing UltimateBasic code; look up the exact syntax of a command before using it",
      "");
    console.log(`UltimateBasic: manual + ${ex.length} examples + ${tpl.length} templates (${ub.rev})`);
  } else console.warn("UltimateBasic: no MANUAL.md found, left out (--ub <checkout>)");

  const vma = depSource("vma", vmaArg, "VMA", path.join("docs", "VMA-Manual.md"));
  if (vma && fs.existsSync(path.join(vma.dir, "docs", "VMA-Manual.md"))) {
    writeOut("languages/vma/VMA-Manual.md", fs.readFileSync(path.join(vma.dir, "docs", "VMA-Manual.md"), "utf8"), stats);
    const atpl = listFiles(path.join(root, "templates"), (n) => /\.asm$/i.test(n));
    for (const f of atpl) writeOut(`languages/vma/templates/${f}.md`, asMarkdown(`Assembly template (VA): ${f}`, "asm", fs.readFileSync(path.join(root, "templates", f), "utf8")), stats);
    lines.push(
      "### VMA (VA's assembler, .asm) and ACME",
      "- **Manual:** `knowledge/languages/vma/VMA-Manual.md` (syntax, directives, expressions, every VA macro: .sprite_init, .sid, .sid_player, .koala, .level, .joystick, .turbo_set …)",
      "- **Templates:** `knowledge/languages/vma/templates/` (VMA; `acme-*` = ACME syntax)",
      "- **Use when:** writing VMA assembly; check a directive or macro before using it",
      "");
    console.log(`VMA: manual + ${atpl.length} templates (${vma.rev})`);
  } else console.warn("VMA: no docs/VMA-Manual.md found, left out (--vma <checkout>)");

  const help = path.join(root, "docs", "Oscar64 C Help.md");
  const inc = [path.join(root, "tools", "oscar64", "include"), path.resolve(root, "..", "oscar64", "include")].find((d) => fs.existsSync(d));
  if (fs.existsSync(help)) writeOut("languages/oscar64/Oscar64 C Help.md", fs.readFileSync(help, "utf8"), stats);
  const upstream = path.resolve(root, "..", "oscar64", "oscar64.md");
  if (fs.existsSync(upstream)) writeOut("languages/oscar64/oscar64.md", fs.readFileSync(upstream, "utf8"), stats);
  // the C64 side of the library: no other machines (c128, cx16, nes, plus4, vic20)
  const headers = inc ? listFiles(inc, (n) => n.endsWith(".h")).filter((f) => !/^(c128|cx16|nes|plus4|vic20|new|opp)\//.test(f)) : [];
  for (const f of headers) writeOut(`languages/oscar64/include/${f}.md`, asMarkdown(`Oscar64 header <${f}>`, "c", fs.readFileSync(path.join(inc, f), "utf8")), stats);
  const uci = path.join(root, "tools", "ultimate-uci");
  const uciHeaders = fs.existsSync(uci) ? listFiles(path.join(uci, "include"), (n) => n.endsWith(".h")) : [];
  for (const f of uciHeaders) writeOut(`languages/oscar64/ultimate-uci/${f}.md`, asMarkdown(`ultimate-uci-oscar64 header "${f}"`, "c", fs.readFileSync(path.join(uci, "include", f), "utf8")), stats);
  const uciDocs = uciHeaders.length ? listFiles(path.join(uci, "docs"), (n) => n.endsWith(".md")) : [];
  for (const f of uciDocs) writeOut(`languages/oscar64/ultimate-uci/${f}`, fs.readFileSync(path.join(uci, "docs", f), "utf8"), stats);
  const ctpl = listFiles(path.join(root, "templates"), (n) => /\.c$/i.test(n));
  for (const f of ctpl) writeOut(`languages/oscar64/templates/${f}.md`, asMarkdown(`Oscar64 C template (VA): ${f}`, "c", fs.readFileSync(path.join(root, "templates", f), "utf8")), stats);
  lines.push(
    "### Oscar64 C (.c / .h)",
    "- **Help:** `knowledge/languages/oscar64/Oscar64 C Help.md` (types, options, C64 library, __asm, pragmas, #embed, memory layout)" + (fs.existsSync(upstream) ? "; full upstream manual `knowledge/languages/oscar64/oscar64.md`" : ""),
    `- **Library headers:** \`knowledge/languages/oscar64/include/\` (${headers.length} headers: c64/vic.h, c64/sprites.h, c64/rasterirq.h, c64/joystick.h, c64/memmap.h, gfx/bitmap.h, audio/sidfx.h …) — the exact function signatures`,
    ...(uciHeaders.length ? ["- **Ultimate library (ultimate-uci-oscar64, bundled, on the include path):** `knowledge/languages/oscar64/ultimate-uci/` — UCI files / network / REU / palette, turbo, Ultimate Audio, MOD player, Upic pictures on the Ultimate 64 and C64 Ultimate: manuals and headers (`#include \"ultimate_common_lib.h\"` …)"] : []),
    "- **Templates:** `knowledge/languages/oscar64/templates/`",
    "- **Use when:** writing C for Oscar64; check a library function's header before calling it",
    "");
  console.log(`Oscar64: help + ${headers.length} headers + ${ctpl.length} templates${inc ? "" : " (no include folder: run scripts/build-tools.mjs)"}`);
  fs.appendFileSync(path.join(out, "index-template.md"), lines.join("\n"));
}

function wanted(name) {
  const lower = name.toLowerCase();
  return (lower.endsWith(".md") || lower.endsWith(".txt")) && !SKIP_FILES.has(lower);
}

// The Windows MSI (WiX) only takes file names that fit code page 1252, so "ő" / "ű" and
// the like become their plain letter ("belső" → "belso").
function safeName(name) {
  if (/^[\x20-\x7e\u00a0-\u00ff]*$/.test(name)) return name;
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_");
}

function copyTree(from, to, stats) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "__pycache__") continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, safeName(entry.name));
    if (entry.isDirectory()) copyTree(src, dst, stats);
    else if (entry.isFile() && wanted(entry.name)) {
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(src, dst);
      stats.files++;
      stats.bytes += fs.statSync(dst).size;
    }
  }
}

const src = source();
const kb = path.join(src.dir, "knowledge");
if (!fs.existsSync(path.join(kb, "index-template.md"))) {
  console.error(`No knowledge/index-template.md in ${src.dir}`);
  process.exit(1);
}
for (const entry of fs.readdirSync(out, { withFileTypes: true })) {
  if (entry.name !== "README.md") fs.rmSync(path.join(out, entry.name), { recursive: true, force: true });
}
const stats = { files: 0, bytes: 0 };
copyTree(kb, out, stats);
languages(stats);
fs.writeFileSync(path.join(out, "VERSION"), `C64AssemblyExpert ${src.rev}\n`);
console.log(`knowledge/: ${stats.files} files, ${(stats.bytes / 1048576).toFixed(1)} MB (${src.rev})`);
