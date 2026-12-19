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

// UltimateBasic has no .upic_* of its own: it gets the VMA's code as a small driver at $1B00 in one file with
// the picture. Every entry gives the zero page, $01 and the interrupt flag back, so the UB program and the
// KERNAL's keyboard scan run between two frames. The file starts at $1000 (zeros up to $1AFF, where the
// display code goes), so the UB compiler reports a program that runs into it.
const _UPIC_UB_ORG = 0x1000;
function _upicDriverAsm(file) {
  const copy = function(label, from, to, last) {
    return ["    LDX #" + last, label + ":", "    LDA " + from + ",X", "    STA " + to + ",X", "    DEX", "    BPL " + label];
  };
  return [
    "* = $1B00",
    "    JMP d_palette",
    "    JMP d_init",
    "    JMP d_show",
    "    JMP d_off",
    "d_ok:",
    "    .byte 0",
    "d_std:",
    "    .byte 0",
    "d_palette:",
    "    .upic_palette",
    "    RTS",
    "d_init:",
    "    PHP",
    "    SEI",
    "    JSR d_save",
    "    .upic_init",
    "    LDA #$00",
    "    ROL",
    "    EOR #$01",
    "    STA d_ok",
    "    LDA $02",
    "    STA d_std",
    "    JMP d_restore",
    "d_show:",
    "    LDA d_ok",
    "    BEQ d_ret",
    "    PHP",
    "    SEI",
    "    JSR d_save",
    "    LDA #$35",
    "    STA $01",
    "    LDA d_std",
    "    STA $02",
    "    .upic_show",
    "d_restore:",
  ].concat(copy("d_r1", "d_zp", "$B0", 39), copy("d_r2", "d_zp+40", "$FB", 3), [
    "    LDA d_zp+44",
    "    STA $02",
    "    LDA d_zp+45",
    "    STA $01",
    "    PLP",
    "d_ret:",
    "    RTS",
    "d_off:",
    "    LDA #$00",
    "    STA $D031",
    "    STA d_ok",
    "    LDA #$1B",
    "    STA $D011",
    "    LDA #$0E",
    "    STA $D020",
    "    RTS",
    "d_save:",
  ], copy("d_s1", "$B0", "d_zp", 39), copy("d_s2", "$FB", "d_zp+40", 3), [
    "    LDA $02",
    "    STA d_zp+44",
    "    LDA $01",
    "    STA d_zp+45",
    "    RTS",
    "d_zp:",
    "    .fill 46, 0",
    "d_end:",
    ".assert d_end <= $2000, \"the driver runs into the picture\"",
    ".upic_load \"" + file + "\"",
  ]).join("\n") + "\n";
}
// The driver's PRG → the file for `incbin "…", $1000`: up to $BFFF.
function _upicUbData(prg) {
  const out = new Uint8Array(0xC000 - _UPIC_UB_ORG);
  out.set(Uint8Array.from(prg).subarray(2), (prg[0] | (prg[1] << 8)) - _UPIC_UB_ORG);
  return out;
}
function _upicProgramUb(file) {
  return [
    "# UPIC viewer: 320x200, any of 16 colours on every pixel",
    "# Needs a C64 Ultimate or an Ultimate 64 Elite-II (64 MHz), PAL or NTSC:",
    "# F2 menu -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo Registers.",
    "# VICE cannot run this.",
    "#",
    "# Memory: $1000-$1FFF display code, $2000-$BFFF picture. The main program stays below",
    "# $1000; the subs go to $C000 (the org below), so this program has no arrays there.",
    "",
    "const upic_palette = $1B00     # the picture's colours",
    "const upic_init = $1B03        # 64 MHz and the display code",
    "const upic_show = $1B06        # one frame",
    "const upic_off = $1B09         # 1 MHz and the text screen again",
    "const upic_ok = $1B0C          # 1 after upic_init: the picture can be shown",
    "",
    "var key = 0",
    "",
    "sys upic_palette",
    "sys upic_init",
    "if peek(upic_ok) = 1 then",
    "  while key = 0",
    "    sys upic_show              # every frame, or the picture flickers",
    "    call each_frame()",
    "    key = inkey()",
    "  wend",
    "  sys upic_off",
    "else",
    "  cls",
    "  print \"this picture needs 64 mhz:\"",
    "  print \"a c64 ultimate or ultimate 64 elite-ii\"",
    "  print \"turbo control = turbo registers\"",
    "end",
    "",
    "incbin \"" + file + "\", $1000",
    "org $C000",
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
async function _upicBuild(source, basicStub) {
  const input = _vmaTextInput(source);
  input.assets = { "picture.bin": Array.from(_upicBytes()) };
  const prg = _vmaBuildResult(await _vmaAnalyze(input, basicStub));
  if (prg?.ok) return prg;
  if (prg?.errors?.length) showCompileErrorDialog(prg.errors);
  else showViceToast(prg?.error || t("ultimateRunFailed"), true);
  return null;
}
async function _upicSaveUb() {
  if (!window.electronAPI?.vmaAnalyze) { showViceToast(t("vmaNeedsDesktop"), true); return; }
  const prg = await _upicBuild(_upicDriverAsm("picture.bin"), false);
  if (prg) await _upicSaveWithSource(_upicUbData(prg.bytes), "-ub.bin", ".ub", _upicProgramUb);
}

async function _upicRun() {
  const host = (document.getElementById("ultimate-host")?.value || ultimateHost).trim();
  // the Ultimate emulator (ue2emu 0.7.2+ draws UPIC): in its run mode, or without a real machine
  const emulator = _ue2Ready && (!host || runMode === "ue2" || runMode === "ue2-d64");
  if (!host && !emulator) { showViceToast(t("ultimateNotConfigured"), true); return; }
  if (!window.electronAPI?.runOnUltimate) { showViceToast(t("vmaNeedsDesktop"), true); return; }
  const prg = await _upicBuild(_upicProgramAsm("picture.bin"), true);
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
