// The app's key handling (_w64KeyDown / _w64KeyUp) on the bundled built-in C64: no key or SHIFT
// stays down in the matrix, and BASIC reads what was typed. Own process, see vice-debug-check.mjs.
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..", "..", "www", "vice");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, msg) => { if (!ok) { console.error("FAIL " + msg); process.exit(1); } };

const app = createRequire(import.meta.url)("./load-app.js")();
const create = (await import(pathToFileURL(join(dir, "vice.js")).href)).default;
const v = await create({ noInitialRun: true, locateFile: (n) => join(dir, n.replace(/^x64sc\./, "vice.")), print() {}, printErr() {} });
v._vice_web_boot();
const t0 = Date.now();
while (v._vice_web_frame_number() < 150 && Date.now() - t0 < 60000) await sleep(50);
check(v._vice_web_frame_number() >= 150, "boot");

app.setTimeout = setTimeout;
app.viceMod = v;
app.run("_w64S().mod = viceMod");
const S = app.run("_w64S()");
const down = (code, key, mod = {}) => app._w64KeyDown({ code, key, ...mod });
const up = (code) => app._w64KeyUp({ code });
const idle = async () => { while (S.keyTimer || S.keyQueue.length) await sleep(10); };
const matrix = () => Array.from({ length: 8 }, (_, r) => v._vice_web_keyboard_row(r));
const released = async (msg) => { await idle(); check(S.held.size === 0 && matrix().every((r) => r === 0), `${msg}: matrix ${matrix()}`); };
const shift = { shiftKey: true };

down("ShiftLeft", "Shift", shift); down("Digit2", '"', shift); up("ShiftLeft"); up("Digit2");
await released('SHIFT released before "');
down("ShiftLeft", "Shift", shift); down("Equal", "+", shift); up("ShiftLeft"); up("Equal");
await released("SHIFT released before +");
down("ShiftLeft", "Shift", shift); await idle();
check(matrix()[1] === 0x80, "SHIFT works after a + : matrix " + matrix());
up("ShiftLeft"); await released("SHIFT");
down("Digit2", "2"); down("ShiftLeft", "Shift", shift); up("Digit2"); up("ShiftLeft");
await released("SHIFT pressed while 2 is down");
down("ShiftLeft", "Shift", shift); down("Digit2", '"', shift); app._w64ReleaseKeys();
await released("focus lost");
down("KeyA", "a"); down("MetaLeft", "Meta", { metaKey: true }); down("KeyC", "c", { metaKey: true });
await released("Cmd");
S.joy = 2; down("ArrowUp", "ArrowUp"); S.joy = 0; up("ArrowUp");
await idle(); check((v._vice_web_joystick_value(2) & 0x0f) === 0, "joystick port changed while held");

// ?"HI" with every key overlapping the next one, as in fast typing
down("Enter", "Enter"); up("Enter"); await idle(); await sleep(300);
down("ShiftLeft", "Shift", shift); down("Slash", "?", shift); up("Slash");
down("Digit2", '"', shift); up("ShiftLeft");
down("KeyH", "h"); up("Digit2"); up("KeyH"); down("KeyI", "i"); up("KeyI");
down("ShiftLeft", "Shift", shift); down("Digit2", '"', shift); up("ShiftLeft"); up("Digit2");
down("Enter", "Enter"); up("Enter");
await released("typing"); await sleep(500);
const p = v._vice_web_monitor_memory_peek(0x0400, 1000);
const screen = Array.from(v.HEAPU8.slice(p, p + 1000), (c) => c === 0x20 ? " " : c > 0 && c < 27 ? String.fromCharCode(64 + c) : c > 0x20 && c < 0x40 ? String.fromCharCode(c) : "~").join("");
check(/\?"HI" {35}HI /.test(screen), "screen: " + screen.replace(/ {3,}/g, "  "));
console.log("vice keyboard: ok");
process.exit(0);
