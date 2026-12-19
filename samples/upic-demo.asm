; ==========================================
; UPIC viewer: 320x200, any of 16 colours on every pixel
; ==========================================
; Needs a C64 Ultimate or an Ultimate 64 Elite-II (64 MHz), PAL or NTSC:
; F2 menu -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo Registers.
; The picture's own colours need the Ultimate Command Interface (C64 and
; Cartridge Settings) and a firmware with the palette commands; without them
; the picture shows in the colours of the menu. VICE cannot run this.
;
; The four macros do the work: the VIC's display is off, and the CPU writes
; $D020 once a pixel as the beam passes, 63 cycles for 8 pixels.
;
; Memory: $1000-$1AFF display code (written by .upic_init), $2000-$BFFF picture.
; Free: up to $0FFF, $1B00-$1FFF, $C000-$CFFF, $E000-$FFF9.
; Zero page: $02, $B0-$D7, $FB-$FE.

* = $0801

    .upic_palette           ; the picture's colours, at 1 MHz
    .upic_init              ; 64 MHz and the display code; a shift in cycles may follow: 8 = a pixel right
    BCS no_turbo

main:
    .upic_show              ; one frame
; the picture is drawn, the beam is in the lower border: your code here, about 105
; raster lines a frame on PAL, 55 on NTSC. Interrupts stay off, the ROMs are out.
    JMP main

no_turbo:
    LDA #$01
    STA $0286
    JSR $E544
.text 3, 9, "THIS PICTURE NEEDS 64 MHZ:"
.text 3, 11, "A C64 ULTIMATE OR ULTIMATE 64 ELITE-II"
.text 3, 13, "F2 MENU, U64 SPECIFIC SETTINGS,"
.text 3, 14, "TURBO CONTROL = TURBO REGISTERS"
halt:
    JMP halt

.upic_load "upic-demo.bin"
