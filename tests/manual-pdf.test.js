// scripts/build-manual-pdf.mjs: the Markdown → HTML step of the manual PDFs (the browser print is not run here).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "scripts", "build-manual-pdf.mjs")).href);

for (const file of ["Visual Assembler Manual.md", "Visual Assembler Manual.hu.md"]) {
  test(`${file}: every #link of the manual has its heading`, async () => {
    const { markdownToHtml } = await load();
    const { broken } = markdownToHtml(fs.readFileSync(path.join(__dirname, "..", file), "utf8"));
    assert.deepEqual(broken, []);
  });
}

test("tables, code, nested lists, line breaks and heading ids", async () => {
  const { markdownToHtml } = await load();
  const md = [
    "## SID Editor (3-voice tracker)", "", "- [Hi-Res / Multicolor](#hi-res--multicolor)", "  - inner `a<b>`", "",
    "### Hi-Res / Multicolor", "", "| Key | What |", "|---|---|", "| `$D027+n` | **colour** \\| x |", "",
    "line one", "line two", "", "```", "LDA #$01", "```", "", "> **Tip:** see <https://example.com>",
  ].join("\n");
  const { body, broken } = markdownToHtml(md);
  assert.deepEqual(broken, []);
  assert.match(body, /<h2 id="sid-editor-3-voice-tracker">/);
  assert.match(body, /<ul><li><a href="#hi-res--multicolor">Hi-Res \/ Multicolor<\/a>\n<ul><li>inner <code>a&lt;b&gt;<\/code><\/li><\/ul><\/li><\/ul>/);
  assert.match(body, /<td><code>\$D027\+n<\/code><\/td><td><strong>colour<\/strong> \| x<\/td>/);
  assert.match(body, /<p>line one<br>\nline two<\/p>/);
  assert.match(body, /<pre><code>LDA #\$01<\/code><\/pre>/);
  assert.match(body, /<blockquote><p><strong>Tip:<\/strong> see <a href="https:\/\/example.com">https:\/\/example.com<\/a><\/p><\/blockquote>/);
});

test("a README: HTML logo and badges kept, joined lines, pictures and links resolved", async () => {
  const { readmeToHtml } = await load();
  const md = [
    "# VMA", "<!-- badges:start -->", '<p align="center">', '  <img src="assets/logo.png" width="30%">', "</p>", "<!-- badges:end -->", "",
    "line one", "line two, [Manual](docs/a.md), [site](https://example.com)",
  ].join("\r\n");
  const { body, broken } = readmeToHtml(md, "file:///repo/README.md", "https://example.com/blob/main/");
  assert.deepEqual(broken, []);
  assert.match(body, /<p align="center">\n {2}<img src="file:\/\/\/repo\/assets\/logo.png" width="30%">\n<\/p>/);
  assert.match(body, /<p>line one line two, <a href="https:\/\/example.com\/blob\/main\/docs\/a.md">Manual<\/a>, <a href="https:\/\/example.com">site<\/a><\/p>/);
  assert.doesNotMatch(body, /badges|HTMLBLOCK/);
});
