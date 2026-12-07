#!/usr/bin/env node
// Copies the C64 Assembly Expert knowledge base (text only) into knowledge/ for the AI assistant.
// Usage: node scripts/build-knowledge.mjs [--from <C64AssemblyExpert checkout>]
// Without --from (or the C64_EXPERT_DIR env) the pinned commit is cloned.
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
const fromArg = args.includes("--from") ? args[args.indexOf("--from") + 1] : process.env.C64_EXPERT_DIR || "";
const out = path.join(root, "knowledge");

function source() {
  if (fromArg) return { dir: path.resolve(fromArg), rev: "local" };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "va-knowledge-"));
  const run = (a) => execFileSync("git", a, { cwd: work, stdio: "inherit" });
  run(["init", "-q"]);
  run(["remote", "add", "origin", REPO]);
  run(["fetch", "-q", "--depth", "1", "origin", REV]);
  run(["checkout", "-q", "FETCH_HEAD"]);
  return { dir: work, rev: REV };
}

function wanted(name) {
  const lower = name.toLowerCase();
  return (lower.endsWith(".md") || lower.endsWith(".txt")) && !SKIP_FILES.has(lower);
}

function copyTree(from, to, stats) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "__pycache__") continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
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
fs.writeFileSync(path.join(out, "VERSION"), `C64AssemblyExpert ${src.rev}\n`);
console.log(`knowledge/: ${stats.files} files, ${(stats.bytes / 1048576).toFixed(1)} MB (${src.rev})`);
