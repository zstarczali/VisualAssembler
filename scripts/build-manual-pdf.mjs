#!/usr/bin/env node
// Renders the manuals to the bundled A4 PDFs with a headless Chromium browser (Edge, Chrome or Brave):
//   Visual Assembler Manual.md    -> docs/Visual Assembler Manual.pdf
//   Visual Assembler Manual.hu.md -> docs/Visual Assembler Manual.hu.pdf
// The Markdown is turned into HTML here (no dependencies; the subset the manuals use, with line breaks
// kept as in the VS Code Markdown PDF extension's "breaks" mode) and styled by manual.css.
// Usage: node scripts/build-manual-pdf.mjs [en|hu|vma-en|vma-hu|vma-readme ...]   Browser: MANUAL_PDF_BROWSER=<path> overrides the search.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANUALS = {
  en: ["Visual Assembler Manual.md", "docs/Visual Assembler Manual.pdf"],
  hu: ["Visual Assembler Manual.hu.md", "docs/Visual Assembler Manual.hu.pdf"],
  // only when named: the VMA manual in its own repository next to this one
  "vma-en": ["../VMA/docs/VMA-Manual.md", "../VMA/docs/VMA-Manual.pdf"],
  "vma-hu": ["../VMA/docs/VMA-Manual.hu.md", "../VMA/docs/VMA-Manual.hu.pdf"],
  // its README: a GitHub page (HTML logo and badges, no "breaks" mode, links relative to the repository)
  "vma-readme": ["../VMA/README.md", "../VMA/README.pdf", { title: "VMA", lang: "en", repo: "https://github.com/zstarczali/VMA/blob/main/" }],
};

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ── inline ──────────────────────────────────────────────────────────────────
function inline(src) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = src;
  // code spans (one or more backticks), escapes, autolinks: taken out before anything else
  s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => hold(`<code>${esc(code.trim() ? code.replace(/^ (.*) $/, "$1") : code)}</code>`));
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|<>])/g, (_, ch) => hold(esc(ch)));
  s = s.replace(/<((?:https?|mailto):[^>\s]+)>/g, (_, url) => hold(`<a href="${esc(url)}">${esc(url)}</a>`));
  s = esc(s);
  s = s.replace(/!?\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, text, url) => `<a href="${url}">${text}</a>`);
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__(?=\S)([\s\S]*?\S)__(?!\w)/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*\w])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>");
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  for (let n = 0; n < 4 && s.includes("\u0000"); n++) s = s.replace(/\u0000(\d+)\u0000/g, (_, k) => keep[k]);
  return s;
}
const plain = (src) => inline(src).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

// heading ids as GitHub / VS Code make them: lower case, punctuation dropped, every space a hyphen
function slugger() {
  const used = new Map();
  return (text) => {
    const base = plain(text).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const n = used.get(base) || 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

// ── blocks ──────────────────────────────────────────────────────────────────
const RE = {
  fence: /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)\s*$/,
  heading: /^(#{1,6})\s+(.*?)\s*#*\s*$/,
  hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
  quote: /^\s{0,3}>\s?/,
  item: /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/,
  tableSep: /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/,
};
const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, "    ").length;
const blank = (l) => !l.trim();
const startsBlock = (l, next) => RE.fence.test(l) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l) || RE.item.test(l) ||
  (l.trim().startsWith("|") && next !== undefined && RE.tableSep.test(next));
const cells = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());

function blocks(lines, slug, tight = false) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) { i++; continue; }
    let m;
    if ((m = RE.fence.exec(line))) {
      const ind = m[1].length, mark = m[2], body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(mark) && RE.fence.test(lines[i]))) body.push(lines[i++].slice(Math.min(ind, indentOf(lines[i - 1]))));
      i++;
      out.push(`<pre><code${m[3] ? ` class="language-${m[3]}"` : ""}>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    if ((m = RE.heading.exec(line))) {
      const lv = m[1].length;
      out.push(`<h${lv} id="${esc(slug(m[2]))}">${inline(m[2])}</h${lv}>`);
      i++;
      continue;
    }
    if (RE.hr.test(line)) { out.push("<hr>"); i++; continue; }
    if (line.trim().startsWith("|") && i + 1 < lines.length && RE.tableSep.test(lines[i + 1])) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
      const td = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ""}>${inline(c)}</${tag}>`;
      let html = `<table><thead><tr>${head.map((c, k) => td("th", c, k)).join("")}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const row = cells(lines[i++]);
        html += `<tr>${head.map((_, k) => td("td", row[k] ?? "", k)).join("")}</tr>`;
      }
      out.push(html + "</tbody></table>");
      continue;
    }
    if (RE.quote.test(line)) {
      const body = [];
      while (i < lines.length && !blank(lines[i]) && (RE.quote.test(lines[i]) || !startsBlock(lines[i], lines[i + 1]))) body.push(lines[i++].replace(RE.quote, ""));
      out.push(`<blockquote>${blocks(body, slug)}</blockquote>`);
      continue;
    }
    if ((m = RE.item.exec(line))) {
      const base = indentOf(line), ordered = /\d/.test(m[2]);
      const items = [];
      let loose = false;
      while (i < lines.length) {
        const im = RE.item.exec(lines[i]);
        if (!im || indentOf(lines[i]) !== base || /\d/.test(im[2]) !== ordered) break;
        const width = base + im[2].length + im[3].length;
        const body = [im[4]];
        i++;
        while (i < lines.length) {
          const l = lines[i];
          if (blank(l)) {
            let j = i;
            while (j < lines.length && blank(lines[j])) j++;
            if (j < lines.length && indentOf(lines[j]) >= width) { loose = loose || !RE.item.test(lines[j]) || indentOf(lines[j]) === base; while (i < j) body.push(lines[i++].trim()); continue; }
            break;
          }
          if (indentOf(l) >= width) { body.push(l.replace(new RegExp(`^ {0,${width}}`), "")); i++; continue; }
          if (indentOf(l) > base && RE.item.test(l)) { body.push(l.replace(new RegExp(`^ {0,${width}}`), "")); i++; continue; }
          if (!startsBlock(l, lines[i + 1]) && indentOf(l) > base) { body.push(l.trim()); i++; continue; }
          if (!startsBlock(l, lines[i + 1]) && !RE.item.test(l) && body.length && !blank(body[body.length - 1])) { body.push(l.trim()); i++; continue; }
          break;
        }
        items.push(body);
        let j = i;
        while (j < lines.length && blank(lines[j])) j++;
        if (j > i && j < lines.length && RE.item.test(lines[j]) && indentOf(lines[j]) === base) { loose = true; i = j; }
      }
      const tag = ordered ? "ol" : "ul";
      const start = ordered && parseInt(m[2], 10) !== 1 ? ` start="${parseInt(m[2], 10)}"` : "";
      out.push(`<${tag}${start}>${items.map((b) => `<li>${blocks(b, slug, !loose)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && !blank(lines[i]) && (!para.length || !startsBlock(lines[i], lines[i + 1]))) para.push(lines[i++].trim());
    const text = para.map((l) => inline(l.replace(/\s{2,}$/, ""))).join("<br>\n");
    out.push(tight ? text : `<p>${text}</p>`);
  }
  return out.join("\n");
}

export function markdownToHtml(md) {
  const slug = slugger();
  const body = blocks(md.replace(/\r\n?/g, "\n").split("\n"), slug);
  const ids = new Set([...body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  const broken = [...new Set([...body.matchAll(/href="#([^"]+)"/g)].map((m) => decodeURIComponent(m[1])).filter((id) => !ids.has(id)))];
  return { body, broken };
}

// A README as GitHub shows it: comments dropped, `<p align=…>` … `</p>` kept as HTML, the lines of a
// paragraph joined, pictures from the folder of the file, relative links into the repository.
export function readmeToHtml(md, dirUrl, repo) {
  const held = [];
  const text = md.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->\n?/g, "")
    .replace(/^<p align[\s\S]*?^<\/p>$/gm, (html) => `\n\nHTMLBLOCK${held.push(html) - 1}X\n\n`);
  const { body, broken } = markdownToHtml(text);
  return {
    broken,
    body: body.replace(/<br>\n/g, " ")
      .replace(/<p>HTMLBLOCK(\d+)X<\/p>/g, (_, k) => held[k])
      .replace(/src="(?!https?:|file:|data:)([^"]+)"/g, (_, src) => `src="${new URL(src, dirUrl).href}"`)
      .replace(/href="(?!https?:|mailto:|#)([^"]+)"/g, (_, href) => `href="${repo}${href}"`),
  };
}

// ── browser ─────────────────────────────────────────────────────────────────
function findBrowser() {
  if (process.env.MANUAL_PDF_BROWSER) return process.env.MANUAL_PDF_BROWSER;
  const pf = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = {
    darwin: ["Microsoft Edge", "Google Chrome", "Chromium", "Brave Browser"].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`),
    win32: pf.flatMap((p) => [`${p}\\Microsoft\\Edge\\Application\\msedge.exe`, `${p}\\Google\\Chrome\\Application\\chrome.exe`]),
  }[process.platform] || ["/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find((p) => fs.existsSync(p));
}

function printPdf(browser, htmlFile, pdfFile, online) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "va-manual-pdf-"));
  try {
    execFileSync(browser, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--user-data-dir=${profile}`, "--no-pdf-header-footer", "--run-all-compositor-stages-before-draw",
      ...(online ? ["--virtual-time-budget=20000"] : []), // the badges come from the network
      `--print-to-pdf=${pdfFile}`, pathToFileURL(htmlFile).href], { stdio: "ignore", timeout: 180000 });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

function build(lang, browser) {
  const [src, out, readme] = MANUALS[lang];
  const md = fs.readFileSync(path.join(ROOT, src), "utf8");
  const { body, broken } = readme ? readmeToHtml(md, pathToFileURL(path.join(ROOT, src)), readme.repo) : markdownToHtml(md);
  if (broken.length) console.warn(`${src}: links to missing headings: ${broken.map((b) => "#" + b).join(", ")}`);
  const css = fs.readFileSync(path.join(ROOT, "manual.css"), "utf8");
  const html = `<!DOCTYPE html>
<html lang="${readme?.lang ?? lang.replace("vma-", "")}"><head><meta charset="utf-8"><title>${esc(readme?.title ?? path.basename(src))}</title>
<style>
@page { size: A4; margin: 15mm 12mm 15mm 12mm; }
body { padding: 0 12px; }
pre { white-space: pre-wrap; overflow-wrap: break-word; }
h1, h2, h3, h4 { break-after: avoid; }
tr, pre, blockquote { break-inside: avoid; }
a { color: #0b5cad; text-decoration: none; }
${css}
</style></head><body>
${body}
</body></html>`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "va-manual-html-"));
  const htmlFile = path.join(tmp, "manual.html");
  fs.writeFileSync(htmlFile, html);
  const pdfFile = path.join(ROOT, out);
  const before = fs.existsSync(pdfFile) ? fs.statSync(pdfFile).mtimeMs : 0;
  try {
    printPdf(browser, htmlFile, pdfFile, !!readme);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (!fs.existsSync(pdfFile) || fs.statSync(pdfFile).mtimeMs === before) throw new Error(`${out}: the browser wrote no PDF`);
  console.log(`${out}  (${Math.round(fs.statSync(pdfFile).size / 1024)} KB)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const langs = process.argv.slice(2).length ? process.argv.slice(2) : ["en", "hu"];
  const bad = langs.filter((l) => !MANUALS[l]);
  if (bad.length) { console.error(`unknown manual: ${bad.join(", ")} (${Object.keys(MANUALS).join(", ")})`); process.exit(2); }
  const browser = findBrowser();
  if (!browser) { console.error("No Chromium browser found (Edge, Chrome, Chromium or Brave); set MANUAL_PDF_BROWSER."); process.exit(1); }
  for (const lang of langs) build(lang, browser);
}
