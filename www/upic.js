// UPIC: 320×200 pixels, any of 16 colours on every pixel, on a C64 Ultimate / Ultimate 64 Elite-II
// at 64 MHz. The display is blanked and the CPU writes $D020 once a pixel as the beam passes.
// Upic, its 384×256 picture and the .upic format are Aleksi Eeben's; the same technique: Martin
// Piper's Mega Multicolour Mode and the $D020 variant of Chris Garrett and Brandon Staggs. The code
// here is VA's own, no line of it comes from those. The editor is the third mode of the Hi-Res editor (_hgUpic, app.js).
//
// .upic file: Upic 1.3 (locked 3 October 2026; docs/UPIC_MANUAL.md of github.com/xahmol/ultimate-uci-oscar64):
// 256-byte header ("Upic1.3" $AE, sizes, text at $30, 16 x RGB at $D0) + 384×256 pixels, 192 byte columns
// of 256 rows; converters up to 1.2 wrote the 49152 bytes alone. VA's 320×200 sits where the C64's own
// window is: x 32, y 26; the rest is the border colour.
//
// The viewer's data file (40960 bytes, loads to $2000-$BFFF as it is): one 256-byte page per byte column
// (160 pages), row y at offset y: low nibble = left pixel, high nibble = right pixel. The 56 bytes
// after the 200 rows are free, except:
//   page 0, 200-247: the 16 colours, R G B each
//   page 1, 200-203: "UPIC", 204: version (1), 205: border colour, 206: 1 = the picture has its own colours
const _UPIC_SIZE = 40960;
const _UPIC_META = 256 + 200;
const _UPIC_FILE_X = 32, _UPIC_FILE_Y = 26;
var _upicName = "picture";

/* ── Files ── */
function _upicEncode(pix, colors, border, own) {
  const out = new Uint8Array(_UPIC_SIZE);
  for (let c = 0; c < 160; c++)
    for (let y = 0; y < 200; y++) out[c * 256 + y] = (pix[y * 320 + c * 2] & 15) | ((pix[y * 320 + c * 2 + 1] & 15) << 4);
  colors.forEach(function(v, i) { out[200 + i * 3] = v >> 16; out[201 + i * 3] = (v >> 8) & 255; out[202 + i * 3] = v & 255; });
  out.set([0x55, 0x50, 0x49, 0x43, 1, border & 15, own ? 1 : 0], _UPIC_META);
  return out;
}
function _upicDecode(src) {
  if (src.length !== _UPIC_SIZE) return null;
  if (String.fromCharCode.apply(null, Array.from(src.slice(_UPIC_META, _UPIC_META + 4))) !== "UPIC" || src[_UPIC_META + 4] !== 1) return null;
  const pix = new Uint8Array(64000), colors = [];
  for (let c = 0; c < 160; c++)
    for (let y = 0; y < 200; y++) {
      const b = src[c * 256 + y];
      pix[y * 320 + c * 2] = b & 15;
      pix[y * 320 + c * 2 + 1] = b >> 4;
    }
  for (let i = 0; i < 16; i++) colors.push((src[200 + i * 3] << 16) | (src[201 + i * 3] << 8) | src[202 + i * 3]);
  return { pix: pix, colors: src[_UPIC_META + 6] ? colors : null, border: src[_UPIC_META + 5] & 15 };
}
function _upicEncodeFile(pix, colors, border) {
  const out = new Uint8Array(49408);
  out.set([0x55, 0x70, 0x69, 0x63, 0x31, 0x2E, 0x33, 0xAE, 0x80, 1, 0, 1, 16, 0, 0, 0xC0]);   // 384, 256, 16, 49152
  out.fill(0x20, 0x30, 0xD0);
  new TextEncoder().encode("Created with C64 Visual Assembler").forEach(function(b, i) { out[0x30 + 120 + i] = b; });
  colors.forEach(function(v, i) { out.set([v >> 16, (v >> 8) & 255, v & 255], 0xD0 + i * 3); });
  out.fill((border & 15) * 17, 256);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x += 2)
    out[256 + ((x + _UPIC_FILE_X) >> 1) * 256 + y + _UPIC_FILE_Y] = (pix[y * 320 + x] & 15) | ((pix[y * 320 + x + 1] & 15) << 4);
  return out;
}
// cut: there is picture outside the 320×200 window, which is not kept.
function _upicDecodeFile(src) {
  const v13 = src.length === 49408 && src[0] === 0x55 && src[7] === 0xAE;
  if (!v13 && src.length !== 49152) return null;
  const base = v13 ? 256 : 0, pix = new Uint8Array(64000), border = src[base] & 15, colors = [];
  let cut = false;
  for (let x = 0; x < 384; x++) for (let y = 0; y < 256; y++) {
    const b = src[base + (x >> 1) * 256 + y], col = x & 1 ? b >> 4 : b & 15, px = x - _UPIC_FILE_X, py = y - _UPIC_FILE_Y;
    if (px >= 0 && px < 320 && py >= 0 && py < 200) pix[py * 320 + px] = col;
    else if (col !== border) cut = true;
  }
  if (v13) for (let i = 0; i < 16; i++) colors.push((src[0xD0 + i * 3] << 16) | (src[0xD1 + i * 3] << 8) | src[0xD2 + i * 3]);
  return { pix: pix, colors: v13 ? colors : null, border: border, cut: cut };
}
// Atari ST low resolution: Degas .PI1 (2-byte resolution, 16 colours, 32000 bytes) and NEOchrome
// .NEO (128-byte header, the colours at 4). 4 interleaved bitplanes, 4 words for 16 pixels.
function _upicDecodeSt(src) {
  const word = function(at) { return (src[at] << 8) | src[at + 1]; };
  let palAt, pixAt;
  if (src.length === 32128 && word(0) === 0 && word(2) === 0) { palAt = 4; pixAt = 128; }
  else if ((src.length === 32034 || src.length === 32066) && word(0) === 0) { palAt = 2; pixAt = 34; }
  else return null;
  const words = [];
  for (let i = 0; i < 16; i++) words.push(word(palAt + i * 2));
  // the STE's 4th bit is the lowest one, stored on top; without it the 3 ST bits span the whole range
  const ste = words.some(function(w) { return w & 0x888; });
  const level = function(n) { return ste ? (((n & 7) << 1) | (n >> 3)) * 17 : Math.round((n & 7) * 255 / 7); };
  const colors = words.map(function(w) { return (level((w >> 8) & 15) << 16) | (level((w >> 4) & 15) << 8) | level(w & 15); });
  const pix = new Uint8Array(64000);
  for (let y = 0; y < 200; y++) for (let g = 0; g < 20; g++) {
    const at = pixAt + y * 160 + g * 8;
    for (let x = 0; x < 16; x++) {
      let c = 0;
      for (let p = 0; p < 4; p++) c |= ((word(at + p * 2) >> (15 - x)) & 1) << p;
      pix[y * 320 + g * 16 + x] = c;
    }
  }
  return { pix: pix, colors: colors, border: 0 };
}

/* ── The viewer ── */
// A whole VMA program for the data file; the display code is in the VMA's own .upic_* macros.
function _upicProgramAsm(file) {
  return [
    "; ==========================================",
    "; UPIC viewer: 320x200, any of 16 colours on every pixel",
    "; ==========================================",
    "; Needs a C64 Ultimate or an Ultimate 64 Elite-II (64 MHz), PAL or NTSC:",
    "; F2 menu -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo Registers.",
    "; The picture's own colours need the Ultimate Command Interface (C64 and",
    "; Cartridge Settings) and a firmware with the palette commands; without them",
    "; the picture shows in the colours of the menu. VICE cannot run this.",
    ";",
    "; The four macros do the work: the VIC's display is off, and the CPU writes",
    "; $D020 once a pixel as the beam passes, 63 cycles for 8 pixels.",
    ";",
    "; Memory: $1000-$1AFF display code (written by .upic_init), $2000-$BFFF picture.",
    "; Free: up to $0FFF, $1B00-$1FFF, $C000-$CFFF, $E000-$FFF9.",
    "; Zero page: $02, $B0-$D7, $FB-$FE.",
    "",
    "* = $0801",
    "",
    "    .upic_palette           ; the picture's colours, at 1 MHz",
    "    .upic_init              ; 64 MHz and the display code; a shift in cycles may follow: 8 = a pixel right",
    "    BCS no_turbo",
    "",
    "main:",
    "    .upic_show              ; one frame",
    "; the picture is drawn, the beam is in the lower border: your code here, about 105",
    "; raster lines a frame on PAL, 55 on NTSC. Interrupts stay off, the ROMs are out.",
    "    JMP main",
    "",
    "no_turbo:",
    "    LDA #$01",
    "    STA $0286",
    "    JSR $E544",
    ".text 3, 9, \"THIS PICTURE NEEDS 64 MHZ:\"",
    ".text 3, 11, \"A C64 ULTIMATE OR ULTIMATE 64 ELITE-II\"",
    ".text 3, 13, \"F2 MENU, U64 SPECIFIC SETTINGS,\"",
    ".text 3, 14, \"TURBO CONTROL = TURBO REGISTERS\"",
    "halt:",
    "    JMP halt",
    "",
    ".upic_load \"" + file + "\"",
  ].join("\n") + "\n";
}

// The same for UltimateBasic 1.7.0+, which has the picture's commands itself.
function _upicProgramUb(file) {
  return [
    "# UPIC viewer: 320x200, any of 16 colours on every pixel",
    "# Needs a C64 Ultimate or an Ultimate 64 Elite-II (64 MHz), PAL or NTSC:",
    "# F2 menu -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo Registers.",
    "# VICE cannot run this.",
    "#",
    "# Memory: $1000-$BFFF display code and picture. The main program stays below $1000;",
    "# the subs and then the arrays go to $C000.",
    "",
    "upic load \"" + file + "\"",
    "",
    "var key = 0",
    "",
    "upic on                        # the picture's colours, 64 MHz",
    "if upic() then",
    "  while key = 0",
    "    upic show                  # every frame, or the picture flickers",
    "    call each_frame()",
    "    key = inkey()",
    "  wend",
    "  upic off                     # 1 MHz and the text screen again",
    "else",
    "  print \"this picture needs 64 mhz:\"",
    "  print \"a c64 ultimate or ultimate 64 elite-ii\"",
    "  print \"turbo control = turbo registers\"",
    "end",
    "",
    "# Your code: about 100 raster lines a frame on PAL, 50 on NTSC. The text screen is off.",
    "sub each_frame()",
    "end",
  ].join("\n") + "\n";
}

/* ── The editor's UPIC mode ── */
function _upicColors() {
  return _hgUpicPal ? _hgUpicPal.slice() : _C64_PALETTES[_editorPalette].slice();
}
function _upicBytes() {
  return _upicEncode(_hgPixU, _upicColors(), _hgPaper, !!_hgUpicPal);
}
// .upic, viewer data, .pi1 or .neo bytes into the editor; false = none of them.
function _upicImportBytes(bytes, name) {
  const r = _upicDecodeFile(bytes) || _upicDecode(bytes) || _upicDecodeSt(bytes);
  if (!r) return false;
  _hgInit();
  _hgPushUndo();
  _hgUpic = true;
  _hgMulti = false;
  _hgPixU.set(r.pix);
  _hgUpicPal = r.colors;
  _hgPaper = r.border;
  if (name) _upicSetName(name);
  _hgRenderAll();
  if (r.cut) showViceToast(t("hgUpicCut"), true, true);
  return true;
}
function _upicSetName(path) {
  const base = String(path).replace(/\\/g, "/").split("/").pop().replace(/\.[^.]*$/, "");
  _upicName = base.replace(/[^\w.-]+/g, "_") || "picture";
}
// The UPIC checkbox, and Multi-Color while UPIC is on. mode: "upic" | "multi" | "hires".
function _upicSetMode(mode) {
  if (mode === _hgMode()) return;
  _hgInit();
  _hgPushUndo();
  if (mode === "upic") {
    const pix = new Uint8Array(64000);
    for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) pix[y * 320 + x] = _hgGet(_hgMulti ? x >> 1 : x, y);
    _hgPixU.set(pix);
    _hgUpicPal = null;
    _hgUpic = true;
    _hgMulti = false;
  } else {
    // back under the VIC-II's limits: converted like an imported picture
    const multi = mode === "multi", w = multi ? 160 : 320, cols = _upicColors(), rgba = new Uint8ClampedArray(w * 200 * 4);
    for (let y = 0; y < 200; y++) for (let x = 0; x < w; x++) {
      const c = cols[_hgPixU[y * 320 + (multi ? x * 2 : x)]], i = (y * w + x) * 4;
      rgba[i] = c >> 16; rgba[i + 1] = (c >> 8) & 255; rgba[i + 2] = c & 255; rgba[i + 3] = 255;
    }
    _hgApplyConverted(_hgPngConvert(rgba, w, 200, multi, { palette: "editor", dither: "none" }));
  }
  _hgSelection = null;
  _hgPasteMode = false;
  _hgRenderAll();
}
function _upicSetColors(colors) {
  _hgPushUndo();
  _hgUpicPal = colors;
  _hgRenderAll();
}

// The data file, then its viewer (`source(name)`) next to it; the viewer opens in the editor.
async function _upicSaveWithSource(bytes, suffix, ext, source) {
  const api = window.electronAPI;
  const res = await _saveBinFile(bytes, _upicName + suffix);
  if (!api?.saveTextFile) {
    navigator.clipboard.writeText(source(_upicName + suffix)).then(function() { _hgStatusFlash(t("copied")); }).catch(function() {});
    return false;
  }
  if (!res?.filePath) { if (res?.error) showViceToast(res.error, true); return false; }
  const path = res.filePath.replace(/\\/g, "/");
  const stem = path.replace(/\.[^./]*$/, "");
  let file = stem + ext;
  for (let n = 2; (await api.readBinFile(file))?.ok; n++) file = stem + "-" + n + ext;   // never over an existing source
  const saved = await api.saveTextFile(file, source(path.split("/").pop()));
  if (!saved?.ok) { showViceToast(saved?.error || "?", true); return false; }
  document.getElementById("hires-editor-dialog")?.close();
  await _studioOpenForeign(file, "");
  const note = ext !== ".asm" || assemblerSyntax === "kick" ? "" : " " + t("hgUpicNeedsVma");
  showViceToast(tf("hgUpicSaved", { name: file.split("/").pop() }) + note, false, true);
  return true;
}
function _upicSaveProgram() {
  return _upicSaveWithSource(_upicBytes(), "-upic.bin", ".asm", _upicProgramAsm);
}
// A VMA source around the picture ("picture.bin"); null after showing what went wrong.
async function _upicBuild(source) {
  const input = _vmaTextInput(source);
  input.assets = { "picture.bin": Array.from(_upicBytes()) };
  const prg = _vmaBuildResult(await _vmaAnalyze(input, true));
  if (prg?.ok) return prg;
  if (prg?.errors?.length) showCompileErrorDialog(prg.errors);
  else showViceToast(prg?.error || t("ultimateRunFailed"), true);
  return null;
}
function _upicSaveUb() {
  return _upicSaveWithSource(_upicEncodeFile(_hgPixU, _upicColors(), _hgPaper), ".upic", ".ub", _upicProgramUb);
}

async function _upicRun() {
  const host = (document.getElementById("ultimate-host")?.value || ultimateHost).trim();
  // the Ultimate emulator (ue2emu 0.7.2+ draws UPIC): in its run mode, or without a real machine
  const emulator = _ue2Ready && (!host || runMode === "ue2" || runMode === "ue2-d64");
  if (!host && !emulator) { showViceToast(t("ultimateNotConfigured"), true); return; }
  if (!window.electronAPI?.runOnUltimate) { showViceToast(t("vmaNeedsDesktop"), true); return; }
  const prg = await _upicBuild(_upicProgramAsm("picture.bin"));
  if (!prg) return;
  if (emulator) {
    showViceToast(t("workProgressRunUe2"), false, true);
    const res = await window.electronAPI.ue2RunPrg(Array.from(prg.bytes));
    _ue2RefreshSettings();
    showViceToast(res?.ok ? t("workProgressSuccessUe2") : _ue2ErrorText(res), !res?.ok, true);
    return;
  }
  const password = (document.getElementById("ultimate-password")?.value || ultimatePassword).trim() || null;
  const result = await window.electronAPI.runOnUltimate(host, password, Array.from(prg.bytes));
  showViceToast(result?.ok ? t("hgUpicSent") : result?.error || t("ultimateRunFailed"), !result?.ok, true);
}

function _upicSetup() {
  const $ = function(id) { return document.getElementById(id); };
  const read = function(file, done) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function() { done(new Uint8Array(reader.result)); };
    reader.readAsArrayBuffer(file);
  };
  $("hg-upic")?.addEventListener("change", function(e) { _upicSetMode(e.target.checked ? "upic" : "hires"); });
  $("hg-upic-load")?.addEventListener("click", function() { $("hg-upic-file")?.click(); });
  $("hg-upic-file")?.addEventListener("change", function(e) {
    const file = e.target.files && e.target.files[0];
    read(file, function(bytes) { if (!_upicImportBytes(bytes, file.name)) showViceToast(t("hgUpicInvalid"), true); });
    e.target.value = "";
  });
  $("hg-upic-save")?.addEventListener("click", async function() {
    const res = await _saveBinFile(_upicEncodeFile(_hgPixU, _upicColors(), _hgPaper), _upicName + ".upic");
    if (res?.filePath) _upicSetName(res.filePath);
  });
  $("hg-upic-program")?.addEventListener("click", _upicSaveProgram);
  $("hg-upic-ub")?.addEventListener("click", _upicSaveUb);
  $("hg-upic-run")?.addEventListener("click", _upicRun);
  // one undo step for a whole session of the colour picker
  let picking = false;
  $("hg-upic-color")?.addEventListener("input", function(e) {
    if (!picking) { _hgPushUndo(); picking = true; }
    const colors = _upicColors();
    colors[_hgColor] = parseInt(e.target.value.slice(1), 16);
    _hgUpicPal = colors;
    _hgRenderAll();
  });
  $("hg-upic-color")?.addEventListener("change", function() { picking = false; });
  $("hg-upic-pal-load")?.addEventListener("click", function() { $("hg-upic-pal-file")?.click(); });
  $("hg-upic-pal-file")?.addEventListener("change", function(e) {
    const file = e.target.files && e.target.files[0];
    read(file, function(bytes) {
      const colors = _u64PalColors({ incBinBytes: bytes });
      if (colors) _upicSetColors(Array.from(colors));
      else showViceToast(t("u64PaletteBadFile"), true);
    });
    e.target.value = "";
  });
  $("hg-upic-pal-save")?.addEventListener("click", function() { _saveBinFile(new TextEncoder().encode(_palToVpl(_upicColors())), _upicName + ".vpl"); });
  $("hg-upic-pal-reset")?.addEventListener("click", function() { if (_hgUpicPal) _upicSetColors(null); });
}
_upicSetup();

/* ── UPIC pixel data (.bin) ── */
// A .bin of pixels the way UPIC keeps the screen, as a program stores its pictures (e.g. the graphics a
// game copies from the REU): byte columns one after the other, each `h` rows from the top, two pixels a
// byte (low nibble = the left one), any of 16 colours. The file does not say h: _upicRawHeight takes the
// one where the neighbouring pixels across two columns match best. The colours: a .vpl next to it.

// The share of rows where a column's right pixel differs from the next column's left one.
function _upicRawScore(b, h) {
  const w = Math.floor(b.length / h);
  let diff = 0, n = 0;
  for (let c = 0; c + 1 < w; c++) for (let r = 0; r < h; r++, n++) if ((b[c * h + r] >> 4) !== (b[(c + 1) * h + r] & 15)) diff++;
  return n ? diff / n : 1;
}
// The column height (8..256, dividing the length, at least 4 columns); 0 = none fits.
function _upicRawHeight(b) {
  let best = 0, score = 2;
  for (let h = 8; h <= 256; h++) {
    if (b.length % h || b.length / h < 4) continue;
    const s = _upicRawScore(b, h);
    if (s < score - 1e-9) { best = h; score = s; }
  }
  return best;
}
// Pixels (0..15, 255 = past the data): `wrap` byte columns a strip (0 = all in one), strips under each other.
function _upicRawPixels(b, h, wrap) {
  const cols = Math.max(1, Math.ceil(b.length / h));
  const per = wrap > 0 ? Math.min(wrap, cols) : cols;
  const strips = Math.ceil(cols / per), w = per * 2, height = strips * h;
  const pix = new Uint8Array(w * height).fill(255);
  for (let c = 0; c < cols; c++) {
    const x = (c % per) * 2, y0 = Math.floor(c / per) * h;
    for (let r = 0; r < h; r++) {
      const i = c * h + r;
      if (i >= b.length) break;
      pix[(y0 + r) * w + x] = b[i] & 15;
      pix[(y0 + r) * w + x + 1] = b[i] >> 4;
    }
  }
  return { w, h: height, pix, cols };
}
// The palette for a file: the .vpl whose number is the file's first one (font2.bin → palette2.vpl), else the first.
function _upicRawPaletteIndex(name, pals) {
  const digit = (String(name).replace(/\.[^.]*$/, "").match(/\d/) || [])[0];
  if (digit != null) {
    const i = pals.findIndex(function(p) { return (p.name.replace(/\.[^.]*$/, "").match(/\d/) || [])[0] === digit; });
    if (i >= 0) return i;
  }
  return 0;
}

// The pixels back into the file's bytes: `len` bytes in the layout they were shown in (h rows a column,
// `wrap` columns a strip); pixels outside the data are not written.
function _upicRawEncode(pix, w, len, h, wrap) {
  const cols = Math.max(1, Math.ceil(len / h)), per = wrap > 0 ? Math.min(wrap, cols) : cols;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const c = Math.floor(i / h), x = (c % per) * 2, y = Math.floor(c / per) * h + (i % h);
    out[i] = (pix[y * w + x] & 15) | ((pix[y * w + x + 1] & 15) << 4);
  }
  return out;
}
// The picture's size for `len` bytes shown with column height h and `wrap` columns a strip (0 = one strip).
function _upicRawLayout(len, h, wrap) {
  const cols = Math.max(1, Math.ceil(len / h)), per = wrap > 0 ? Math.min(wrap, cols) : cols;
  return { cols: cols, w: per * 2, h: Math.ceil(cols / per) * h };
}
// A first guess: the detected column height; a long row of columns wraps at 128 (a font: 32 characters).
function _upicRawGuess(bytes) {
  const h = _upicRawHeight(bytes) || Math.min(200, Math.max(1, bytes.length));
  return { h: h, wrap: Math.ceil(bytes.length / h) > 256 ? 128 : 0 };
}

/* ── Layouts: where every byte column of the file shows ── */
// A layout = runs { off, len, x (byte column), y (row) }: the bytes off..off+len-1 are one column at
// (x, y) downwards, w × h pixels in all. The plain one (_upicRawMap): every h bytes a column, `wrap`
// columns a strip. A column table (_upicTableMap): the file is a packed area (e.g. a game's sprites,
// every column only its drawn rows, wherever it fit) and a source lists where each column lives.
function _upicRawMap(len, h, wrap) {
  const lay = _upicRawLayout(len, h, wrap), per = lay.w / 2, runs = [];
  for (let c = 0; c * h < len; c++) runs.push({ off: c * h, len: Math.min(h, len - c * h), x: c % per, y: Math.floor(c / per) * h });
  return { w: lay.w, h: lay.h, runs: runs };
}
// The `.byte` lists of a source by their labels (`name:` then `.byte a, b, …` on the same or the next lines).
function _upicAsmTables(text) {
  const tabs = {}, re = /^\s*([A-Za-z_][\w.]*):\s*((?:\s*\.byte\s+[^\n;]*(?:;[^\n]*)?\n?)+)/gm;
  let m;
  while ((m = re.exec(String(text || "")))) {
    const vals = [];
    for (const line of m[2].split("\n")) {
      const b = line.replace(/;.*/, "").match(/\.byte\s+(.*)/);
      if (b) for (const v of b[1].split(",")) vals.push(_upicAsmNumber(v));
    }
    if (vals.length && vals.every(Number.isFinite)) tabs[m[1]] = vals;
  }
  return tabs;
}
function _upicAsmNumber(v) {
  v = String(v).trim();
  if (/^\$[0-9a-f]+$/i.test(v)) return parseInt(v.slice(1), 16);
  if (/^%[01]+$/.test(v)) return parseInt(v.slice(1), 2);
  return /^\d+$/.test(v) ? +v : NaN;
}
// A column table for a file of `len` bytes: P_page, P_row, P_h (P_top: the column's first row in its
// picture) of the same length, and optionally pictures Q_fl / Q_fh (first column), Q_w (columns).
// The file is the pages' rows from the lowest page and row on, H rows a page (len / 160 for UPIC's 160
// pages when it holds them). The pictures side by side, in rows up to 320 pixels. null: none fits.
function _upicTableMap(tabs, len) {
  const names = Object.keys(tabs);
  for (const pageName of names.filter(function(n) { return /_page$/.test(n); })) {
    const p = pageName.slice(0, -5), page = tabs[pageName], row = tabs[p + "_row"], h = tabs[p + "_h"], top = tabs[p + "_top"];
    if (!row || !h || row.length !== page.length || h.length !== page.length) continue;
    const used = page.map(function(_, i) { return i; }).filter(function(i) { return h[i] > 0; });
    if (!used.length) continue;
    const minPage = Math.min.apply(null, used.map(function(i) { return page[i]; }));
    const minRow = Math.min.apply(null, used.map(function(i) { return row[i]; }));
    let H = Math.max.apply(null, used.map(function(i) { return row[i] + h[i] - minRow; }));
    if (len % 160 === 0 && len / 160 >= H) H = len / 160;
    const off = function(i) { return (page[i] - minPage) * H + row[i] - minRow; };
    if (used.some(function(i) { return off(i) < 0 || off(i) + h[i] > len || row[i] - minRow + h[i] > H; })) continue;
    // the pictures: Q_fl / Q_fh / Q_w, else every column on its own
    let pics = null, picName = "";
    for (const n of names.filter(function(x) { return /_fl$/.test(x); })) {
      const q = n.slice(0, -3), fl = tabs[n], fh = tabs[q + "_fh"] || fl.map(function() { return 0; }), w = tabs[q + "_w"];
      if (!w || w.length !== fl.length || fh.length !== fl.length) continue;
      const list = fl.map(function(lo, k) { return { first: lo | (fh[k] << 8), w: w[k] }; });
      if (list.every(function(s) { return s.first + s.w <= page.length; })) { pics = list; picName = q; break; }
    }
    if (!pics) pics = page.map(function(_, i) { return { first: i, w: 1 }; });
    const runs = [], ROW_W = 160;
    let x = 0, y = 0, rowH = 0, width = 0;
    for (const pic of pics) {
      let ph = 0;
      for (let c = 0; c < pic.w; c++) { const i = pic.first + c; ph = Math.max(ph, (top ? top[i] : 0) + h[i]); }
      if (x && x + pic.w > ROW_W) { x = 0; y += rowH + 2; rowH = 0; }
      for (let c = 0; c < pic.w; c++) {
        const i = pic.first + c;
        if (h[i] > 0) runs.push({ off: off(i), len: h[i], x: x + c, y: y + (top ? top[i] : 0) });
      }
      width = Math.max(width, x + pic.w);
      x += pic.w + 1;
      rowH = Math.max(rowH, ph);
    }
    return { w: Math.max(2, width * 2), h: Math.max(1, y + rowH), runs: runs, names: [p, picName].filter(Boolean) };
  }
  return null;
}
// Is the table about this file? Any file long enough fits a table, so it opens with one only when the
// file's name starts with the table's name (spr0.bin ↔ spr_fl / spc_page) or the source names the file.
function _upicTableFor(map, fileName, source) {
  const base = String(fileName || "").toLowerCase();
  const stem = base.replace(/\.[^.]*$/, "").replace(/[\d_]+$/, "");
  if (stem && (map.names || []).some(function(n) { return String(n).toLowerCase() === stem; })) return true;
  return !!base && String(source || "").toLowerCase().includes(base);
}
// The pixels of a layout (255 = no byte of the file there).
function _upicMapPixels(b, map) {
  const pix = new Uint8Array(map.w * map.h).fill(255);
  for (const r of map.runs) for (let k = 0; k < r.len; k++) {
    const v = b[r.off + k], i = (r.y + k) * map.w + r.x * 2;
    pix[i] = v & 15;
    pix[i + 1] = v >> 4;
  }
  return pix;
}
// Back into the bytes: a copy of `base` with every shown byte from the pixels.
function _upicMapEncode(pix, map, base) {
  const out = Uint8Array.from(base);
  for (const r of map.runs) for (let k = 0; k < r.len; k++) {
    const i = (r.y + k) * map.w + r.x * 2;
    out[r.off + k] = (pix[i] & 15) | ((pix[i + 1] & 15) << 4);
  }
  return out;
}
// The byte under a pixel: { off, col (the run's index) } or null.
function _upicMapAt(map, x, y) {
  const bx = x >> 1;
  for (let c = 0; c < map.runs.length; c++) {
    const r = map.runs[c];
    if (r.x === bx && y >= r.y && y < r.y + r.len) return { off: r.off + y - r.y, col: c };
  }
  return null;
}
// The column tables of the .asm sources next to a file: [{ name, map }].
async function _upicTableMaps(path, len) {
  const api = window.electronAPI, found = [];
  if (!path || !api?.oscarListDir) return found;
  let list = null;
  try { list = await api.oscarListDir(path.replace(/\/[^/]*$/, "")); } catch (_) {}
  for (const e of (list?.ok ? list.entries : []).filter(function(x) { return !x.dir && /\.(asm|s|inc|a65)$/i.test(x.name); })) {
    const res = await api.readTextFile(e.path);
    if (!res?.ok || !/_page\s*:/.test(res.content)) continue;
    const map = _upicTableMap(_upicAsmTables(res.content), len);
    if (map) found.push({ name: e.name, map: map, match: _upicTableFor(map, path.split("/").pop(), res.content) });
  }
  return found;
}

/* ── UPIC editor: the Hi-Res editor's UPIC mode on a raw pixel .bin of any size ── */
// Opened from a project tree (a .bin) or Tools → UPIC Editor. The Hi-Res editor's own picture, undo and
// zoom are put aside and come back when the dialog closes. Only what makes sense here shows
// (.hg-dialog--upe hides Multi-Color, Koala, the cell paper, MIX, picture import and the 320×200 exports).
// Saving writes the bytes in the layout they came in: the column height and the wrap only show them.
var _upe = null;

function _upeDialog() { return document.getElementById("hires-editor-dialog"); }
function _upeMap() { return _upe.layout > 0 ? _upe.tables[_upe.layout - 1].map : _upicRawMap(_upe.len, _upe.h, _upe.wrap); }
function _upeBytes() { return _upicMapEncode(_hgPixU, _upe.map, _upe.base); }
function _upeDirty() {
  if (!_upe) return false;
  const b = _upeBytes(), s = _upe.saved;
  if (b.length !== s.length) return true;
  for (let i = 0; i < b.length; i++) if (b[i] !== s[i]) return true;
  return false;
}
// The bytes shown with column height h and `wrap` columns a strip; the undo history starts again.
// A column table's gaps get the file's most common colour (a packed area's background).
function _upeShow(bytes, h, wrap, layout) {
  _upe.h = h;
  _upe.wrap = wrap;
  if (layout != null) _upe.layout = layout;
  _upe.base = Uint8Array.from(bytes);
  _upe.map = _upeMap();
  const pix = _upicMapPixels(bytes, _upe.map);
  let fill = _hgPaper;
  if (_upe.layout > 0) {
    const n = new Array(16).fill(0);
    for (const v of bytes) { n[v & 15]++; n[v >> 4]++; }
    fill = n.indexOf(Math.max.apply(null, n));
  }
  _hgUpicSize(_upe.map.w, _upe.map.h);
  for (let i = 0; i < pix.length; i++) _hgPixU[i] = pix[i] === 255 ? fill : pix[i];
  _hgUndo = [];
  _hgRedo = [];
  _hgSelection = null;
  _hgPasteMode = false;
  _hgPasteGhost = null;
  _upeSyncBar();
}
function _upeFit() {
  const wrap = document.getElementById("hg-canvas-wrap");
  if (!wrap || !wrap.clientWidth) return;
  _hgZoom = Math.max(1, Math.min(16, Math.floor(Math.min((wrap.clientWidth - 8) / _hgUW, (wrap.clientHeight - 8) / _hgUH)) || 1));
  const z = document.getElementById("hg-zoom");
  if (z) z.value = String(_hgZoom);
}
function _upeSyncBar() {
  if (!_upe) return;
  const $ = function(id) { return document.getElementById(id); };
  if ($("upe-height")) $("upe-height").value = String(_upe.h);
  if ($("upe-wrap")) $("upe-wrap").value = String(_upe.wrap);
  const layout = $("upe-layout");
  if (layout) {
    layout.innerHTML = "";
    const add = function(v, text) { const o = document.createElement("option"); o.value = String(v); o.textContent = text; layout.appendChild(o); };
    add(0, t("upeLayoutCols"));
    _upe.tables.forEach(function(tb, i) { add(i + 1, tf("upeLayoutTable", { file: tb.name })); });
    layout.value = String(_upe.layout);
    layout.disabled = !_upe.tables.length;
  }
  ["upe-height", "upe-height-down", "upe-height-up", "upe-height-auto", "upe-wrap"].forEach(function(id) { if ($(id)) $(id).disabled = _upe.layout > 0; });
  const sel = $("upe-palette");
  if (sel) {
    sel.innerHTML = "";
    _upe.pals.forEach(function(p, i) { const o = document.createElement("option"); o.value = String(i); o.textContent = p.name; sel.appendChild(o); });
    sel.value = String(_upe.pal);
  }
  const lay = _upicRawLayout(_upe.len, _upe.h, _upe.wrap), extra = _upe.layout > 0 ? 0 : _upe.len % _upe.h;
  if ($("upe-meta")) $("upe-meta").textContent = _upe.layout > 0
    ? tf("upvMeta", { name: _upe.name, bytes: _upe.len, cols: _upe.map.runs.length, h: _upe.map.h, w: _upe.map.w })
    : tf("upvMeta", { name: _upe.name, bytes: _upe.len, cols: lay.cols, h: _upe.h, w: lay.w }) + (extra ? " · " + tf("upvExtra", { n: extra }) : "");
  const title = _upeDialog()?.querySelector(".hg-title");
  if (title) title.textContent = t("upeTitle") + " · " + _upe.name;
}
function _upeSetPalette(i) {
  _upe.pal = i;
  const p = _upe.pals[i];
  _hgUpicPal = p.path ? p.colors.slice() : null;
  // Save .vpl… offers the palette's own name
  _upicSetName(p.path || _upe.name);
}

// The .vpl / .gpl palettes in the folder of `path`; the editor's palette last.
async function _upePalettes(path) {
  const pals = [], api = window.electronAPI;
  if (path) {
    let list = null;
    try { list = await api?.oscarListDir?.(path.replace(/\/[^/]*$/, "")); } catch (_) {}
    for (const e of (list?.ok ? list.entries : []).filter(function(x) { return !x.dir && /\.(vpl|gpl)$/i.test(x.name); })) {
      const res = await api.readTextFile(e.path);
      const colors = res?.ok ? _palParseText(res.content) : null;
      if (colors) pals.push({ name: e.name, path: String(e.path).replace(/\\/g, "/"), colors: colors });
    }
  }
  pals.push({ name: t("upvPalEditor"), path: "", colors: _C64_PALETTES[_editorPalette].slice() });
  return pals;
}

// path: the file, "" = a new picture; bytes: its contents.
async function _upeOpen(path, bytes) {
  const dlg = _upeDialog();
  if (!dlg) return;
  _hgInit();
  if (!_hgMixReady) { _hgMixReady = true; _hgMixLoad(); _hgMixBuildUi(); }
  const norm = String(path || "").replace(/\\/g, "/");
  const pals = await _upePalettes(norm);
  const name = norm ? norm.split("/").pop() : "picture.bin";
  if (!_upe) _upe = { prev: { snap: _hgSnapshot(), undo: _hgUndo, redo: _hgRedo, zoom: _hgZoom, name: _upicName } };
  const tables = await _upicTableMaps(norm, bytes.length);
  Object.assign(_upe, { path: norm, name: name, len: bytes.length, saved: bytes.slice(), pals: pals, pal: 0, tables: tables, layout: tables.findIndex(function(tb) { return tb.match; }) + 1 });
  _hgUpic = true;
  _hgMulti = false;
  _upeSetPalette(pals.length > 1 ? _upicRawPaletteIndex(name, pals.slice(0, -1)) : 0);
  dlg.classList.add("hg-dialog--upe");
  const g = _upicRawGuess(bytes);
  _upeShow(bytes, g.h, g.wrap);
  _hgStatus(null);
  dlg._applyPosition?.();
  if (!dlg.open) dlg.showModal();
  _upeFit();
  _hgRenderAll();
}
// Tools → UPIC Editor: an empty 320×200 picture (as UPIC keeps the screen: 160 columns of 200 rows).
function _upeNew() {
  return _upeOpen("", new Uint8Array(32000).fill(_hgPaper * 17));
}
async function _upeOpenFile() {
  const res = await window.electronAPI?.chooseIncBinFile?.(_upe?.path ? _upe.path.replace(/\/[^/]*$/, "") : "");
  if (!res || res.canceled || !res.filePath) return;
  await _upeOpen(res.filePath, Uint8Array.from(res.bytes || []));
}
// as: always ask for the file.
async function _upeSave(as) {
  if (!_upe) return false;
  const bytes = _upeBytes(), api = window.electronAPI;
  let path = as ? "" : _upe.path;
  if (path && api?.writeBinFile) {
    const r = await api.writeBinFile(path, Array.from(bytes));
    if (!r?.ok) { showViceToast(r?.error || "?", true); return false; }
  } else {
    const r = await _saveBinFile(bytes, _upe.name);
    if (!r?.filePath) { if (r?.error) showViceToast(r.error, true); return false; }
    path = String(r.filePath).replace(/\\/g, "/");
  }
  Object.assign(_upe, { path: path, name: path.split("/").pop(), saved: bytes });
  _upeSyncBar();
  _hgStatusFlash(tf("upeSaved", { name: _upe.name }));
  return true;
}
async function _upeSavePng() {
  if (!_upe) return;
  const cv = document.createElement("canvas");
  cv.width = _hgUW;
  cv.height = _hgUH;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(_hgUW, _hgUH), colors = _upicColors();
  for (let i = 0; i < _hgPixU.length; i++) {
    const c = colors[_hgPixU[i] & 15];
    img.data.set([c >> 16, (c >> 8) & 255, c & 255, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise(function(done) { cv.toBlob(done, "image/png"); });
  if (blob) await _saveBinFile(new Uint8Array(await blob.arrayBuffer()), _upe.name.replace(/\.[^.]*$/, "") + ".png");
}
// The status line in the UPIC editor: the column and the byte of the file under the pointer.
function _upeWhere(x, y) {
  if (!_upe) return "";
  const at = _upicMapAt(_upe.map, x, y);
  if (!at) return "";
  return " · " + tf("upeWhere", { col: at.col, off: "$" + at.off.toString(16).toUpperCase(), nib: x & 1 ? "hi" : "lo" });
}
// The dialog's × and Esc: true = the editor asks first (`close` runs after a yes).
function _upeBeforeClose(close) {
  if (!_upeDirty()) return false;
  _showConfirm(tf("upeUnsavedClose", { name: _upe.name })).then(function(ok) { if (ok) close(); });
  return true;
}
// The Hi-Res editor gets its own picture back.
function _upeLeave() {
  if (!_upe) return;
  const prev = _upe.prev;
  _upe = null;
  const dlg = _upeDialog();
  dlg?.classList.remove("hg-dialog--upe");
  _hgUpicSize(320, 200);
  _hgRestore(prev.snap);
  _hgUndo = prev.undo;
  _hgRedo = prev.redo;
  _hgZoom = prev.zoom;
  _upicName = prev.name;
  _hgSelection = null;
  _hgPasteMode = false;
  const z = document.getElementById("hg-zoom");
  if (z) z.value = String(_hgZoom);
  const title = dlg?.querySelector(".hg-title");
  if (title) title.textContent = t("hgTitle");
}

function _upeSetup() {
  const $ = function(id) { return document.getElementById(id); };
  const dlg = _upeDialog();
  if (!dlg) return;
  dlg.addEventListener("close", _upeLeave);
  $("upic-editor-btn")?.addEventListener("click", function() {
    document.querySelector(".control-menu")?.removeAttribute("open");
    _upeNew();
  });
  $("hg-upe-open")?.addEventListener("click", async function() {
    if (_upeDirty() && !(await _showConfirm(tf("upeUnsavedClose", { name: _upe.name })))) return;
    _upeOpenFile();
  });
  $("hg-upe-save")?.addEventListener("click", function() { _upeSave(false); });
  $("hg-upe-save-as")?.addEventListener("click", function() { _upeSave(true); });
  $("hg-upe-png")?.addEventListener("click", _upeSavePng);
  $("hg-upe-system")?.addEventListener("click", function() { if (_upe?.path) _projOpenInSystem(_upe.path); });
  dlg.addEventListener("keydown", function(e) {
    if (_upe && (e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) { e.preventDefault(); e.stopPropagation(); _upeSave(!!e.shiftKey); }
  });
  // a new layout of the same bytes: what was drawn stays
  const relayout = function(h, wrap) {
    if (!_upe || !(h > 0) || !(wrap >= 0)) return;
    _upeShow(_upeBytes(), h, wrap);
    _hgRenderAll();
  };
  const num = function(el) { const v = parseInt(el.value, 10); return Number.isFinite(v) ? v : NaN; };
  $("upe-height")?.addEventListener("change", function(e) { relayout(Math.min(4096, num(e.target)), _upe?.wrap); });
  $("upe-height-down")?.addEventListener("click", function() { if (_upe && _upe.h > 1) relayout(_upe.h - 1, _upe.wrap); });
  $("upe-height-up")?.addEventListener("click", function() { if (_upe) relayout(_upe.h + 1, _upe.wrap); });
  $("upe-height-auto")?.addEventListener("click", function() {
    if (!_upe) return;
    const h = _upicRawHeight(_upeBytes());
    if (!h) { _hgStatusFlash(t("upvNoHeight")); return; }
    relayout(h, _upe.wrap);
    _upeFit();
    _hgRenderAll();
  });
  $("upe-wrap")?.addEventListener("change", function(e) { relayout(_upe?.h, num(e.target)); });
  $("upe-layout")?.addEventListener("change", function(e) {
    if (!_upe) return;
    _upeShow(_upeBytes(), _upe.h, _upe.wrap, +e.target.value);
    _upeFit();
    _hgRenderAll();
  });
  $("upe-palette")?.addEventListener("change", function(e) {
    if (!_upe) return;
    _upeSetPalette(+e.target.value);
    _hgRenderAll();
  });
}
_upeSetup();
