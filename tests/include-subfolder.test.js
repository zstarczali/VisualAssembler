// An .include with a folder keeps its path when the blocks are written back as text.
const test = require("node:test");
const assert = require("node:assert/strict");
const loadApp = require("./helpers/load-app");

const app = loadApp();

test("an include's folder survives the blocks, also after a reload", () => {
  const out = app.run(`(() => {
    const lines = ['.include "gen/a.asm"', '.include "../lib/b.inc", $0E00', '.include "c.asm"'];
    const blocks = parseExpertText(lines.join("\\n")).filter(b => b.isIncludeMacro);
    const before = blocks.map(_blockToExpertLine);
    // what reloadIncludeBlocks makes of them
    blocks[0].includeFile = "F:/p/gen/a.asm"; blocks[0].includeFileName = "a";
    blocks[1].includeFile = "F:/lib/b.inc"; blocks[1].includeFileName = "b";
    blocks[2].includeFile = "F:/p/c.asm"; blocks[2].includeFileName = "c";
    return { lines, before, after: blocks.map(_blockToExpertLine) };
  })()`);
  assert.equal(JSON.stringify(out.before), JSON.stringify(out.lines));
  assert.equal(JSON.stringify(out.after), JSON.stringify(out.lines));
});
