; ==========================================
; Ultimate raster sprites: hardware sprites with many colors
; ==========================================
; A VIC-II sprite has 1 color (hires) or 3 (multicolor), and of the 3 only one
; is the sprite's own: $D025 and $D026 are shared by all eight. Two tricks
; give a sprite many more:
;   1. overlay: two sprites on the same place, a multicolor one below (body,
;      shadow, highlight) and a hires one above it (a sharp outline). The
;      lower sprite number is in front, so the outline is sprite 2k and the
;      body sprite 2k+1: 4 colors per ball.
;   2. colors per raster line: on every line of a ball the IRQ writes all 4
;      colors again (outline $D027+2k, body $D028+2k, shadow $D025,
;      highlight $D026) from the ball's color ramps. The balls fly in their own
;      bands, so the shared $D025 / $D026 belong to one ball on each line.
; Each ball is 2 x-y expanded sprites (48 x 42 pixels) with 43 lines of 4
; colors: up to 12 different colors in one ball, all 16 on the screen.
;
; Turbo: the 4 color writes must land at the start of the line, before the
; sprite is drawn. On a C64 Ultimate / Ultimate 64 with the turbo registers on
; (F2 menu -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo
; Registers; the Ultimate emulator run mode of VA turns it on by itself) the
; demo runs at 8 MHz with badline timing off (.turbo_set): every write is
; in time. 8 MHz is enough here (4 writes a line), and the Ultimate emulator
; keeps real time at it: at 32-40 MHz it falls behind, and then its VIC
; draws the lines with the colors of other lines. At 1 MHz the writes would
; take half a line and land in the middle of the balls, so without the turbo
; the demo does not start, it only says what to turn on.

* = $0801

; the band of each ball: Y of its top line, 48 lines apart
.const BAND0 = 54
.const LINES = 43
; the sprites at $2000 (outline) and $2040 (body): data pages $80, $81
.const OUTLINE_PAGE = $80
.const BODY_PAGE = $81

    JMP init

.region Init
init:
    SEI
    LDA #$00
    STA $D020
    STA $D021
    LDA #$01
    STA $0286
    JSR $E544
.text 7, 0, "VA ULTIMATE RASTER SPRITES"
; 8 MHz: speed index 5, badline timing off. .turbo_check: are the turbo
; registers on, and does the speed run yet (the firmware holds the CPU at
; 1 MHz for about a second after it starts a program)? Z = 1: no.
.turbo_set 5, 1
.turbo_check
    LBEQ no_turbo
.text 0, 24, " 8 MHZ  8 SPRITES, 4 COLORS EVERY LINE"
    JMP sprites
no_turbo:
    LDA #$01
    STA $0286
    JSR $E544
    LDA #$02
    STA $D020
.text 5, 8, "THIS DEMO NEEDS A C64 ULTIMATE"
.text 9, 9, "OR AN ULTIMATE 64."
.text 2, 12, "TURN ON THE TURBO REGISTERS: F2 MENU,"
.text 2, 13, "U64 SPECIFIC SETTINGS, TURBO CONTROL"
.text 2, 14, "= C64U / U64 TURBO REGISTERS."
.text 2, 17, "(OR THE TURBO DID NOT START IN 5 S.)"
halt:
    JMP halt
sprites:
; outline sprites 0, 2, 4, 6 (hires, in front), bodies 1, 3, 5, 7 (multicolor)
    LDX #$00
sprite_ptr:
    LDA #OUTLINE_PAGE
    STA $07F8,X
    LDA #BODY_PAGE
    STA $07F9,X
    INX
    INX
    CPX #$08
    BNE sprite_ptr
    LDA #$AA
    STA $D01C
    LDA #$FF
    STA $D017
    STA $D01D
    STA $D015
    LDA #$00
    STA $D01B
    JSR update
    LDA #$7F
    STA $DC0D
    LDA $DC0D
    LDA #<irq
    STA $0314
    LDA #>irq
    STA $0315
    LDA $D011
    AND #$7F
    STA $D011
    LDA #$01
    STA $D01A
    STA $D019
    CLI
main_loop:
    JMP main_loop
.endregion

.region Raster IRQ
; One IRQ a frame, a few lines above the first ball; it follows the beam down
; the four bands and sets the colors of every line, then moves the balls.
irq:
    LDA #$FF
    STA $D019
    LDX #$00
obj_loop:
    STX k
; the color ramps of ball k and its two color registers into the line loop
    LDA ov_lo,X
    STA c_ov+1
    LDA ov_hi,X
    STA c_ov+2
    LDA mc_lo,X
    STA c_mc+1
    LDA mc_hi,X
    STA c_mc+2
    LDA m1_lo,X
    STA c_m1+1
    LDA m1_hi,X
    STA c_m1+2
    LDA m2_lo,X
    STA c_m2+1
    LDA m2_hi,X
    STA c_m2+2
    TXA
    ASL
    CLC
    ADC #$27
    STA s_ov+1
    ADC #$01
    STA s_mc+1
; wait for the line above the ball
    LDA ytop,X
    SEC
    SBC #$01
    STA target
wait_top:
    LDA $D012
    CMP target
    BCC wait_top
    LDY #$00
line_loop:
    LDA $D012
line_wait:
    CMP $D012
    BEQ line_wait
c_ov:
    LDA $FFFF,Y
s_ov:
    STA $D027
c_mc:
    LDA $FFFF,Y
s_mc:
    STA $D028
c_m1:
    LDA $FFFF,Y
    STA $D025
c_m2:
    LDA $FFFF,Y
    STA $D026
    INY
    CPY #LINES
    BNE line_loop
    LDX k
    INX
    CPX #$04
    BNE obj_loop
    JSR update
    JMP $EA81

; next phases, the sprite positions, the IRQ line above the first ball
update:
    LDX #$03
phase_loop:
    LDA phase,X
    CLC
    ADC pspeed,X
    STA phase,X
    LDA bphase,X
    CLC
    ADC bspeed,X
    STA bphase,X
    DEX
    BPL phase_loop
    LDA #$00
    STA msb
    LDX #$03
pos_loop:
    STX k
; Y = 4k: the X / Y registers of sprites 2k and 2k+1
    TXA
    ASL
    ASL
    TAY
    LDA phase,X
    TAX
    LDA xlo,X
    STA $D000,Y
    STA $D002,Y
    LDA xhi,X
    BEQ pos_y
    LDX k
    LDA msb
    ORA pairbit,X
    STA msb
pos_y:
    LDX k
    LDA bphase,X
    TAX
    LDA bob,X
    LDX k
    CLC
    ADC band,X
    STA ytop,X
    STA $D001,Y
    STA $D003,Y
    DEX
    BPL pos_loop
    LDA msb
    STA $D010
    LDA ytop
    SEC
    SBC #$04
    STA $D012
    RTS
.endregion

.region Data
band:
.byte BAND0, BAND0+48, BAND0+96, BAND0+144
pairbit:
.byte $03, $0C, $30, $C0
pspeed:
.byte $01, $02, $03, $FE
bspeed:
.byte $03, $05, $04, $06
ov_lo:
.byte <col0_ov, <col1_ov, <col2_ov, <col3_ov
ov_hi:
.byte >col0_ov, >col1_ov, >col2_ov, >col3_ov
mc_lo:
.byte <col0_mc, <col1_mc, <col2_mc, <col3_mc
mc_hi:
.byte >col0_mc, >col1_mc, >col2_mc, >col3_mc
m1_lo:
.byte <col0_m1, <col1_m1, <col2_m1, <col3_m1
m1_hi:
.byte >col0_m1, >col1_m1, >col2_m1, >col3_m1
m2_lo:
.byte <col0_m2, <col1_m2, <col2_m2, <col3_m2
m2_hi:
.byte >col0_m2, >col1_m2, >col2_m2, >col3_m2
; sprite X of each phase: 24-296
xlo:
.byte $A0, $A3, $A7, $AA, $AD, $B1, $B4, $B7, $BB, $BE, $C1, $C4, $C7, $CB, $CE, $D1
.byte $D4, $D7, $DA, $DD, $E0, $E3, $E6, $E9, $EC, $EE, $F1, $F4, $F6, $F9, $FB, $FE
.byte $00, $02, $05, $07, $09, $0B, $0D, $0F, $11, $13, $15, $16, $18, $19, $1B, $1C
.byte $1E, $1F, $20, $21, $22, $23, $24, $25, $25, $26, $27, $27, $27, $28, $28, $28
.byte $28, $28, $28, $28, $27, $27, $27, $26, $25, $25, $24, $23, $22, $21, $20, $1F
.byte $1E, $1C, $1B, $19, $18, $16, $15, $13, $11, $0F, $0D, $0B, $09, $07, $05, $02
.byte $00, $FE, $FB, $F9, $F6, $F4, $F1, $EE, $EC, $E9, $E6, $E3, $E0, $DD, $DA, $D7
.byte $D4, $D1, $CE, $CB, $C7, $C4, $C1, $BE, $BB, $B7, $B4, $B1, $AD, $AA, $A7, $A3
.byte $A0, $9D, $99, $96, $93, $8F, $8C, $89, $85, $82, $7F, $7C, $79, $75, $72, $6F
.byte $6C, $69, $66, $63, $60, $5D, $5A, $57, $54, $52, $4F, $4C, $4A, $47, $45, $42
.byte $40, $3E, $3B, $39, $37, $35, $33, $31, $2F, $2D, $2B, $2A, $28, $27, $25, $24
.byte $22, $21, $20, $1F, $1E, $1D, $1C, $1B, $1B, $1A, $19, $19, $19, $18, $18, $18
.byte $18, $18, $18, $18, $19, $19, $19, $1A, $1B, $1B, $1C, $1D, $1E, $1F, $20, $21
.byte $22, $24, $25, $27, $28, $2A, $2B, $2D, $2F, $31, $33, $35, $37, $39, $3B, $3E
.byte $40, $42, $45, $47, $4A, $4C, $4F, $52, $54, $57, $5A, $5D, $60, $63, $66, $69
.byte $6C, $6F, $72, $75, $79, $7C, $7F, $82, $85, $89, $8C, $8F, $93, $96, $99, $9D
xhi:
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
; the up and down of each phase: -2 .. +2
bob:
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $01, $01, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $01, $01, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02
.byte $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02
.byte $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02
.byte $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $02, $01, $01
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00, $FF, $FF, $FF, $FF, $FF
.byte $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF
.byte $FF, $FF, $FF, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE
.byte $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE
.byte $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE
.byte $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FE, $FF, $FF
.byte $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF, $FF
.byte $FF, $FF, $FF, $FF, $FF, $FF, $00, $00, $00, $00, $00, $00, $00, $00, $00, $00
; ball 0: outline, body, shadow ($D025), highlight ($D026) of each line
col0_ov:
.byte $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $08, $08, $08
.byte $08, $08, $08, $08, $08, $08, $08, $08, $08, $02, $02, $02, $02, $02, $02, $02
.byte $02, $02, $02, $02, $02, $09, $09, $09, $09, $09, $09
col0_mc:
.byte $01, $01, $01, $01, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $08
.byte $08, $08, $08, $08, $08, $08, $08, $08, $08, $08, $0A, $0A, $0A, $02, $02, $02
.byte $02, $02, $02, $02, $02, $02, $02, $02, $09, $09, $09
col0_m1:
.byte $08, $08, $08, $08, $08, $08, $08, $08, $02, $02, $02, $02, $02, $02, $02, $02
.byte $02, $02, $02, $02, $02, $02, $09, $09, $09, $09, $09, $09, $09, $09, $09, $09
.byte $09, $09, $09, $09, $00, $00, $00, $00, $00, $00, $00
col0_m2:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $07
.byte $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07, $07
.byte $07, $07, $07, $07, $0F, $0F, $0F, $0F, $0F, $0F, $0F
; ball 1: outline, body, shadow ($D025), highlight ($D026) of each line
col1_ov:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $03, $03, $03, $03, $03, $03, $03, $0E
.byte $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $06, $06, $06
.byte $06, $06, $06, $06, $06, $06, $06, $06, $06, $06, $06
col1_mc:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $03, $03, $03, $03, $03, $03, $03, $0F
.byte $0F, $0F, $0F, $0F, $0F, $0F, $0C, $0C, $0C, $0C, $0E, $0E, $0E, $0E, $0E, $0E
.byte $0E, $06, $06, $06, $06, $06, $06, $06, $04, $04, $04
col1_m1:
.byte $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $06
.byte $06, $06, $06, $06, $06, $06, $06, $06, $06, $06, $06, $06, $06, $04, $04, $04
.byte $04, $04, $04, $04, $00, $00, $00, $00, $00, $00, $00
col1_m2:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $03, $03, $03, $03, $03, $03, $03, $03, $03, $03
.byte $03, $03, $03, $03, $01, $01, $01, $01, $01, $01, $01
; ball 2: outline, body, shadow ($D025), highlight ($D026) of each line
col2_ov:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $0F
.byte $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0C, $0C, $0C
.byte $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C
col2_mc:
.byte $02, $02, $02, $02, $0A, $0A, $0A, $0A, $08, $08, $08, $07, $07, $07, $07, $0D
.byte $0D, $0D, $05, $05, $05, $05, $03, $03, $03, $03, $0E, $0E, $0E, $06, $06, $06
.byte $06, $04, $04, $04, $0A, $0A, $0A, $0A, $02, $02, $02
col2_m1:
.byte $09, $09, $09, $09, $09, $02, $02, $02, $02, $09, $09, $09, $09, $08, $08, $08
.byte $08, $08, $05, $05, $05, $05, $0B, $0B, $0B, $0B, $06, $06, $06, $06, $06, $06
.byte $06, $06, $06, $04, $04, $04, $04, $0B, $0B, $0B, $0B
col2_m2:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $07
.byte $07, $07, $07, $07, $07, $07, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $01, $01, $01
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01
; ball 3: outline, body, shadow ($D025), highlight ($D026) of each line
col3_ov:
.byte $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $05
.byte $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $0B, $0B, $0B
.byte $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B
col3_mc:
.byte $01, $01, $01, $01, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $05
.byte $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $0B, $0B, $0B
.byte $0B, $0B, $0B, $0B, $09, $09, $09, $09, $09, $09, $09
col3_m1:
.byte $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $05, $0B
.byte $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $09, $09, $09
.byte $09, $09, $09, $09, $00, $00, $00, $00, $00, $00, $00
col3_m2:
.byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $0D
.byte $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $07, $07, $07
.byte $07, $07, $07, $07, $0F, $0F, $0F, $0F, $0F, $0F, $0F
.endregion

.region Variables
k:
.byte $00
target:
.byte $00
msb:
.byte $00
phase:
.byte $00, $40, $80, $C0
bphase:
.byte $00, $20, $40, $60
ytop:
.byte BAND0, BAND0+48, BAND0+96, BAND0+144
.endregion

.assert * <= $2000, "the code runs into the sprites at $2000"

* = $2000
; hires: the outline (24 x 21)
outline:
.byte $00, $FE, $00, $07, $FF, $C0, $0E, $00, $E0, $1C, $00, $70
.byte $30, $00, $18, $60, $00, $0C, $60, $00, $0C, $C0, $00, $06
.byte $C0, $00, $06, $C0, $00, $06, $C0, $00, $06, $C0, $00, $06
.byte $C0, $00, $06, $C0, $00, $06, $60, $00, $0C, $60, $00, $0C
.byte $30, $00, $18, $1C, $00, $70, $0E, $00, $E0, $07, $FF, $C0
.byte $00, $FE, $00, $00
; multicolor: %01 shadow, %10 body, %11 highlight (12 x 21)
body:
.byte $00, $54, $00, $01, $69, $00, $06, $AA, $40, $0B, $AA, $90
.byte $1F, $EA, $A0, $2F, $EA, $A4, $2F, $EA, $A4, $6F, $EA, $94
.byte $6B, $AA, $94, $6A, $AA, $94, $6A, $AA, $94, $6A, $AA, $94
.byte $6A, $AA, $94, $6A, $AA, $94, $2A, $AA, $54, $2A, $AA, $54
.byte $1A, $69, $50, $0A, $55, $50, $05, $55, $40, $01, $55, $00
.byte $00, $54, $00, $00
