// The sample UPIC + software sprites: the engine against a model, its time, and the menu.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compileText, vmaTest } = require("./helpers/vma-cli");
const { upicMachine } = require("./helpers/upic-machine");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const ASM = read("samples/upic-sprites-demo.asm");
const build = () => compileText(ASM, { baseDir: path.join(root, "samples") });
const STANDARDS = [["PAL", 3969, 312, 60], ["NTSC", 4095, 263, 35]];

// the ball rectangles (9 byte columns x 16 rows) and the text (rows 192-199 of byte columns 0-95)
const covered = (m, n) => {
  const g = (name, i) => m.mem[m.at(name) + i], set = new Set();
  for (let b = 0; b < n; b++) {
    const x = g("xlo", b) + g("xhi", b) * 256, y = g("ypos", b);
    assert.ok(x <= 303 && y <= 176, `ball ${b} at ${x}, ${y}`);
    for (let c = 0; c < 9; c++) for (let r = 0; r < 16; r++) set.add(((x >> 1) + c) * 256 + y + r);
  }
  for (let c = 0; c < 96; c++) for (let r = 192; r < 200; r++) set.add(c * 256 + r);
  return set;
};

// the save and restore: after the restore the picture is the original again, after the draw it only
// differs under the balls; the picture is shown in every frame, with as many balls as fit on time
for (const [name, line, lines, start] of STANDARDS) vmaTest(`${name}: the balls are put back right, ${start} balls in every frame`, () => {
  const m = upicMachine(build(), line, lines, 64, { fastShow: true });
  m.mem[0x02] = name === "NTSC" ? 1 : 0;
  const pic = Buffer.from(m.mem.slice(0x2000, 0xC000));
  for (const [file, at] of [["upic-balls.bin", 0x1B00], ["upic-balls-code.bin", 0xC000]]) {
    const want = fs.readFileSync(path.join(root, "samples", file));
    assert.ok(Buffer.from(m.mem.slice(at, at + want.length)).equals(want), `${file} at $${at.toString(16)}`);
  }
  m.run(0x080D, m.at("main"));
  assert.equal(m.mem[m.at("count")], start);
  const text = covered(m, 0), now = () => Buffer.from(m.mem.slice(0x2000, 0xC000));
  for (let u = 0; u < 150; u++) {
    m.run(m.at("main"), m.at("restored"));
    const back = now();
    for (let i = 0; i < pic.length; i++) if (!text.has(i)) assert.equal(back[i], pic[i], `update ${u}: $${(0x2000 + i).toString(16)}`);
    m.run(m.at("restored"), m.at("updated"));
    m.c.pc = m.at("updated");
    const drawn = now(), under = covered(m, start);
    for (let i = 0; i < pic.length; i++) if (!under.has(i)) assert.equal(drawn[i], pic[i], `update ${u}: $${(0x2000 + i).toString(16)} drawn over`);
  }
  const f = m.shows.map((s) => s.frame).slice(2);
  f.forEach((v, i) => i && assert.equal(v, f[i - 1] + 1, "a frame without the picture"));
  assert.equal(m.shows.length, 150, "one update a frame");
  assert.equal(m.mem[m.at("count")], start, "no update was late");
  assert.equal(m.mem[m.at("limit")], 90);
  assert.equal(m.mem[m.at("fps")], name === "NTSC" ? 60 : 50, "the FPS");
});

// a late update lowers the count to what fits, then every update fits; + and - change the count
for (const [name, line, lines] of STANDARDS) vmaTest(`${name}: 90 balls come down to what fits; + and -`, () => {
  const m = upicMachine(build(), line, lines, 64, { fastShow: true });
  m.mem[0x02] = name === "NTSC" ? 1 : 0;
  m.run(0x080D, m.at("main"));
  m.mem[m.at("count")] = 90;
  for (let u = 0; u < 40; u++) { m.run(m.at("main"), m.at("updated")); m.c.pc = m.at("updated"); }
  const max = m.mem[m.at("count")], from = m.shows.length;
  assert.ok(max < 90 && max >= (name === "PAL" ? 60 : 35), `${max} balls`);
  assert.equal(m.mem[m.at("limit")], max);
  for (let u = 0; u < 100; u++) { m.run(m.at("main"), m.at("updated")); m.c.pc = m.at("updated"); }
  assert.equal(m.shows.length - from, 100, "one update a frame");
  assert.equal(m.mem[m.at("count")], max, "no update was late");
  const f = m.shows.map((s) => s.frame).slice(2);
  f.forEach((v, i) => i && assert.equal(v, f[i - 1] + 1, "a frame without the picture"));
  if (process.env.UPIC_TIME) console.log(name, max);
  m.mem[m.at("limit")] = 90;
  m.mem[m.at("count")] = 90;
  const key = (row) => { m.mem[0xDC01] = row; m.run(m.at("keys"), m.at("keys_done")); };
  key(0xFF); key(0xF7); key(0xFF); key(0xF7);
  assert.equal(m.mem[m.at("count")], 80, "- twice");
  key(0xFE); key(0xFE); key(0xFF); key(0xFE);
  assert.equal(m.mem[m.at("count")], 90, "+ twice, held once");
  key(0xFF); key(0xFE);
  assert.equal(m.mem[m.at("count")], 90, "no more than 90");
  m.mem[m.at("limit")] = 52;
  m.mem[m.at("count")] = 50;
  key(0xFF); key(0xFE);
  assert.equal(m.mem[m.at("count")], 52, "no more than MAX");
});

test("the .vas has the text of the .asm, and the menu has the sample", () => {
  assert.equal(JSON.parse(read("samples/upic-sprites-demo.vas")).expertText, ASM, "run scripts/build-upic-sprites-sample.mjs");
  const app = read("www/app.js"), select = read("www/index.html").match(/<select id="sample-select"[\s\S]*?<\/select>/)[0];
  assert.equal([...select.matchAll(/<option value="([^"]+)"/g)].findIndex((o) => o[1] === "upic-sprites-demo"), 44);
  assert.match(app, /sampleOptions\[44\]\.textContent = t\("sampleUpicSpritesDemo"\)/);
  assert.match(app, /sampleSelect\.value === "upic-sprites-demo"/);
  assert.equal(read("www/i18n.js").match(/"sampleUpicSpritesDemo":/g).length, 7);
});
