const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "www");
const css = fs.readFileSync(path.join(root, "style.css"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");

for (const theme of ["ruby", "amethyst", "phosphor", "retro80", "retro8", "norton", "mac", "win11", "win11dark"]) {
  test(`${theme} theme is wired into the CSS, picker, head script and cycle`, () => {
    const block = [...css.matchAll(new RegExp(`html\\[data-theme="${theme}"\\] \\{([^}]*)\\}`, "g"))]
      .find(m => m[1].includes("--bg:"));
    assert.ok(block, `missing html[data-theme="${theme}"] token block`);
    for (const token of ["--bg", "--panel", "--text", "--primary", "--expert-editor-bg", "--hl-mnem", "--monitor-text", "--asm-mnemonic"]) {
      assert.ok(block[1].includes(`${token}:`), `${theme}: ${token} not defined`);
    }
    assert.ok(css.includes(`.theme-option-dot[data-theme-opt="${theme}"]`), `${theme}: picker dot colour missing`);
    assert.ok(html.includes(`data-theme-opt="${theme}" type="button"`), `${theme}: picker option missing`);
    assert.ok(new RegExp(`'${theme}':'#[0-9a-fA-F]{6}'`).test(html), `${theme}: head script background missing`);
    assert.ok(app.includes(`${theme}: "`), `${theme}: not in the toggleTheme cycle`);
  });
}

test("every dialog title bar is in the title bar rules of the Norton, Mac and Windows 11 themes", () => {
  const headers = [...html.matchAll(/<dialog\b[^>]*>\s*<div\b[^>]*>\s*<div class="([a-z0-9 -]*(?:-hdr|play-header)\b[^"]*)"/g)].map(m => m[1].split(" "));
  assert.ok(headers.length > 15, `only ${headers.length} title bars found`);
  const lists = [...css.matchAll(/dialog > div > :is\((\.ai-hdr[^)]*)\)/g)].map(m => m[1].split(/,\s*/));
  assert.ok(lists.length >= 8);
  for (const list of lists) for (const classes of headers) {
    assert.ok(classes.some(c => list.includes(`.${c}`)), `${classes.join(" ")} is not a themed title bar`);
  }
});
