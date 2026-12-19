; ==========================================
; UPIC + software sprites: up to 90 balls over a 16 colour picture
; ==========================================
; Needs a C64 Ultimate or an Ultimate 64 Elite-II (64 MHz), PAL or NTSC:
; F2 menu -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo Registers.
; VICE cannot run this.
;
; A UPIC picture is all border, so VIC sprites cannot show on it: the balls are
; drawn into the picture's bytes. Any pixel may have any of the 16 colours, so
; there is no colour clash. One buffer (two would not fit): the work is done
; after .upic_show, while the beam is outside the picture, from raster line 251
; to line 46 of the next frame.
;
; The balls are compiled sprites (upic-balls-code.bin, written by
; scripts/build-upic-sprites-sample.mjs): one LDY / LDA / STA per byte of the
; ball, no loops, no work for the transparent bytes. Per frame:
;   1. restore the bytes under the balls, the last one first
;   2. move the balls
;   3. draw them: save the bytes under, AND mask, ORA data
; Before every ball the raster is checked: if the picture is due, it is shown
; first and the work goes on after it, so the picture never misses a frame.
; But it is shown half done then: balls taken off, not drawn again, flicker.
; So an update that did not fit lowers the number of balls, and that is the
; most from then on (MAX at the bottom): it settles after one late frame, on
; PAL or NTSC and at whatever speed the machine really runs.
;
; Keys: + / - = 5 balls more / less (5 - 90, up to MAX). It starts with 60 balls
; on PAL, 35 on NTSC. FPS at the bottom: ball updates a second.
;
; The picture: one page per byte column from $2000, the row is the low byte,
; two pixels a byte (low nibble = left).
; Memory: $0801 program, $1000-$1AFF display code (.upic_init), $1B00 ball
; data, $1EC0 text tables, $2000-$BFFF picture, $C000 compiled balls, $CE00
; setup, $D000-$FCFF save areas (128 bytes a ball, RAM under the I/O and the
; KERNAL: $01 = $34 for them), $FD00 ball tables.
; Zero page: $02, $B0-$D7, $FB-$FE (the macros), $03-$0E.

.const MAXB = 90
.const STEP = 5
.const XMAX = 303
.const YMAX = 176                       ; the text is in rows 192-199
.const DUE = 42
.const TEXTLEN = 24                         ; from this line on the picture comes first
.const SP_DRAW0 = $C000                 ; draw a ball at even x
.const SP_DRAW1 = $C003                 ; draw a ball at odd x
.const SP_RESTORE = $C006
.const SP_ROW0 = $C00A                  ; the first row of the first column
.const SP_LIGHT = $C00B                 ; text colours from the picture's palette
.const SP_DARK = $C00C
.const SP_DATA = $1B00
.const scr = $03                        ; the picture (the code adds a column at a time)
.const sv = $05                         ; the ball's save area
.const dp = $07                         ; the ball's data
.const dst = $09
.const tmp = $0B
.const idx = $0C
.const gl = $0D
.const tj = $0E
; tables written at run time, not part of the program
.const pairs = $1EC0
.const dplo = $1EC4
.const dphi = $1ECC
.const glyphs = $1ED4                    ; 19 x 8 bytes
.const xlo = $FD00
.const xhi = xlo + MAXB
.const ypos = xhi + MAXB
.const vx = ypos + MAXB
.const vy = vx + MAXB
.const oldlo = vy + MAXB
.const oldhi = oldlo + MAXB

* = $0801

    JSR font_copy
    .upic_palette
    .upic_init
    LBCS no_turbo
    JSR tables_init         ; $01 = $35 from here: the tables at $FD00 are RAM
    JSR balls_init

main:
    JSR show
    JSR keys
    LDA dirty
    BEQ main_char
    JSR text
main_char:
    JSR text_char
    JSR restore_all
restored:
    JSR check
    JSR move_all
    JSR draw_all
    INC updates
    LDA late
    BEQ updated
    JSR too_many
updated:
    JMP main

; the update did not fit: 1/16 + 1 fewer balls, and no more than that from now on
too_many:
    LDA #$00
    STA late
    LDA count
    LSR
    LSR
    LSR
    LSR
    SEC
    ADC #$00
    STA tmp
    LDA count
    SEC
    SBC tmp
    CMP #STEP
    BCS too_many_set
    LDA #STEP
too_many_set:
    STA count
    STA limit
    LDA #$01
    STA dirty
    RTS

; the picture, and the frame count: a second's ball updates go to the text
show:
    .upic_show
    INC frames
    LDA frames
    CMP fpsframes
    BNE show_done
    LDA #$00
    STA frames
    LDA updates
    STA fps
    LDA #$00
    STA updates
    LDA #$01
    STA dirty
show_done:
    RTS

; the picture first if its time is near (DUE-247: the beam is close to line 46)
check:
    LDA $D011
    BMI check_ok
    LDA $D012
    CMP #DUE
    BCC check_ok
    CMP #248
    BCS check_ok
    LDA #$01
    STA late
    JMP show
check_ok:
    RTS

.region Engine
restore_all:
    LDA drawn
    BEQ restore_done
    STA idx
restore_ball:
    JSR check
    DEC idx
    LDX idx
    LDA oldlo,X
    STA scr
    LDA oldhi,X
    STA scr+1
    JSR save_area
    LDA #$34
    STA $01
    JSR SP_RESTORE
    LDA #$35
    STA $01
    LDA idx
    BNE restore_ball
restore_done:
    RTS

draw_all:
    LDA #$00
    STA idx
draw_ball:
    JSR check
    LDX idx
    LDA xhi,X
    LSR
    LDA xlo,X
    ROR                     ; x / 2 = byte column, C = odd x
    PHP
    CLC
    ADC #$20
    STA scr+1
    STA oldhi,X
    LDA ypos,X
    CLC
    ADC SP_ROW0
    STA scr
    STA oldlo,X
    JSR save_area
    TXA
    AND #$03                ; colour
    ASL
    PLP
    ADC #$00
    TAY
    LDA dplo,Y
    STA dp
    LDA dphi,Y
    STA dp+1
    LDA #$34
    STA $01
    TYA
    LSR
    BCS draw_odd
    JSR SP_DRAW0
    JMP draw_next
draw_odd:
    JSR SP_DRAW1
draw_next:
    LDA #$35
    STA $01
    INC idx
    LDA idx
    CMP count
    BNE draw_ball
    STA drawn
    RTS

; X = ball -> sv = $D000 + X * 128
save_area:
    TXA
    LSR
    STA sv+1
    LDA #$00
    ROR
    STA sv
    LDA sv+1
    CLC
    ADC #$D0
    STA sv+1
    RTS

; bounce: a step out of the range turns the speed round instead
move_all:
    LDX count
    DEX
move_ball:
    LDY #$00
    LDA vx,X
    BPL move_plus
    DEY
move_plus:
    CLC
    ADC xlo,X
    STA dst
    TYA
    ADC xhi,X
    BMI move_turn_x
    STA dst+1
    LDA #<XMAX
    CMP dst
    LDA #>XMAX
    SBC dst+1
    BCC move_turn_x
    LDA dst
    STA xlo,X
    LDA dst+1
    STA xhi,X
    JMP move_y
move_turn_x:
    SEC
    LDA #$00
    SBC vx,X
    STA vx,X
move_y:
    LDA ypos,X
    CLC
    ADC vy,X
    CMP #YMAX+1
    BCS move_turn_y
    STA ypos,X
    JMP move_next
move_turn_y:
    SEC
    LDA #$00
    SBC vy,X
    STA vy,X
move_next:
    DEX
    BPL move_ball
    RTS
.endregion

.region Keys and text
; + and - from the keyboard matrix (the KERNAL is off): $DC00 bit 5, $DC01 bits 0 / 3
keys:
    LDA #$DF
    STA $DC00
    LDA $DC01
    EOR #$FF
    AND #$09
    TAY
    EOR keyprev
    STY keyprev
    STA tmp
    TYA
    AND tmp                 ; pressed now, not before
    STA tmp
    LSR
    BCC keys_minus
    LDA count
    ADC #STEP-1             ; C = 1
    CMP limit
    BCC keys_plus
    BEQ keys_plus
    LDA limit
keys_plus:
    STA count
    STA dirty
keys_minus:
    LDA tmp
    AND #$08
    BEQ keys_done
    LDA count
    CMP #STEP+1
    BCC keys_done
    SBC #STEP
    STA count
    STA dirty
keys_done:
    RTS

; "50 FPS  40 BALLS  MAX 90" into rows 192-199 of the first 100 byte columns:
; the digits now, one character a frame (text_char)
text:
    LDA #$00
    STA dirty
    STA tpos
    LDA fps
    LDX #0
    JSR two_digits
    LDA count
    LDX #8
    JSR two_digits
    LDA limit
    LDX #22
    JMP two_digits

text_char:
    LDA tpos
    CMP #TEXTLEN
    BCS text_done
    INC tpos
    TAX
    ASL
    ASL                     ; 4 byte columns a character
    ADC #$20
    STA dst+1
    LDA #192
    STA dst
    LDA tbuf,X
    ASL
    ASL
    ASL
    STA gl
    LDA #4
    STA tj
text_col:
    LDY #$00
text_row:
    TYA
    CLC
    ADC gl
    TAX
    LDA glyphs,X
    LDX tj
text_shift:
    CPX #4
    BEQ text_pick
    ASL
    ASL
    INX
    JMP text_shift
text_pick:
    ROL
    ROL
    ROL
    AND #$03                ; the two pixels, the left one in bit 1
    TAX
    LDA pairs,X
    STA (dst),Y
    INY
    CPY #8
    BNE text_row
    INC dst+1
    DEC tj
    BNE text_col
text_done:
    RTS

; A (0-99) -> two digits at tbuf+X
two_digits:
    LDY #$00
two_tens:
    CMP #10
    BCC two_units
    SBC #10
    INY
    BNE two_tens
two_units:
    STA tbuf+1,X
    TYA
    STA tbuf,X
    RTS
.endregion

no_turbo:
    LDA #$01
    STA $0286
    JSR $E544
.text 3, 9, "THIS DEMO NEEDS 64 MHZ:"
.text 3, 11, "A C64 ULTIMATE OR ULTIMATE 64 ELITE-II"
.text 3, 13, "F2 MENU, U64 SPECIFIC SETTINGS,"
.text 3, 14, "TURBO CONTROL = TURBO REGISTERS"
halt:
    JMP halt

.region Data
count:
    .byte 60
drawn:
    .byte 0
dirty:
    .byte 1
frames:
    .byte 0
fpsframes:
    .byte 50
updates:
    .byte 0
fps:
    .byte 0
keyprev:
    .byte 0
seed:
    .word $6502
late:
    .byte 0
limit:
    .byte MAXB
tpos:
    .byte 0
; screen codes: 0-9, space, F P S B A L M X
glyph_codes:
    .byte $30, $31, $32, $33, $34, $35, $36, $37, $38, $39, $20, $06, $10, $13, $02, $01, $0C, $0D, $18
; the text in glyphs: "00 FPS  00 BALLS  MAX 00"
tbuf:
    .byte 0, 0, 10, 11, 12, 13, 10, 10, 0, 0, 10, 14, 15, 16, 16, 13, 10, 10, 17, 15, 18, 10, 0, 0
.endregion

.upic_load "upic-demo.bin"

.incbin "upic-balls.bin", $1B00          ; SP_DATA
.incbin "upic-balls-code.bin", $C000

* = $CE00
.region Setup
; the 19 characters of the text from the character ROM
font_copy:
    SEI
    LDA #$33
    STA $01
    LDA #<glyphs
    STA dp
    LDA #>glyphs
    STA dp+1
    LDX #$00
font_char:
    LDA #$00
    STA scr+1
    LDA glyph_codes,X
    ASL
    ROL scr+1
    ASL
    ROL scr+1
    ASL
    ROL scr+1
    STA scr
    LDA scr+1
    ORA #$D0
    STA scr+1
    LDY #7
font_row:
    LDA (scr),Y
    STA (dp),Y
    DEY
    BPL font_row
    LDA dp
    CLC
    ADC #8
    STA dp
    BCC font_next
    INC dp+1
font_next:
    INX
    CPX #19
    BNE font_char
    LDA #$37
    STA $01
    CLI
    RTS

; random places and speeds (xorshift)
balls_init:
    LDX #MAXB-1
init_ball:
    JSR random
    STA xlo,X
    JSR random
    AND #$01
    STA xhi,X
    BEQ init_y
    LDA xlo,X
    AND #$1F
    STA xlo,X
init_y:
    JSR random
    CMP #YMAX+1
    BCC init_y_ok
    SBC #80
init_y_ok:
    STA ypos,X
    JSR random
    AND #$03
    BNE init_vx
    LDA #$01
init_vx:
    STA vx,X
    JSR random
    BPL init_vy
    LDA #$00
    SEC
    SBC vx,X
    STA vx,X
init_vy:
    JSR random
    AND #$01
    CLC
    ADC #$01
    STA vy,X
    JSR random
    BPL init_next
    LDA #$00
    SEC
    SBC vy,X
    STA vy,X
init_next:
    DEX
    BPL init_ball
    RTS

random:
    LDA seed+1
    LSR
    LDA seed
    ROR
    EOR seed+1
    STA seed+1
    ROR
    EOR seed
    STA seed
    EOR seed+1
    STA seed+1
    RTS

; the data of colour and shift, the text's pixel pairs, PAL or NTSC
tables_init:
    LDA #<SP_DATA
    STA dst
    LDA #>SP_DATA
    STA dst+1
    LDX #$00
tables_dp:
    LDA dst
    STA dplo,X
    LDA dst+1
    STA dphi,X
    LDA dst
    CLC
    ADC $C009
    STA dst
    BCC tables_dp_next
    INC dst+1
tables_dp_next:
    INX
    CPX #8
    BNE tables_dp
    LDX #3
tables_pair:
    TXA
    LSR
    LDA SP_DARK             ; right pixel: the high nibble
    BCC tables_pair_r
    LDA SP_LIGHT
tables_pair_r:
    ASL
    ASL
    ASL
    ASL
    STA tmp
    TXA
    AND #$02
    BEQ tables_pair_dark
    LDA SP_LIGHT
    JMP tables_pair_l
tables_pair_dark:
    LDA SP_DARK
tables_pair_l:
    ORA tmp
    STA pairs,X
    DEX
    BPL tables_pair
    LDA #50
    LDX $02                 ; 1 = NTSC
    BEQ tables_pal
    LDA #35
    STA count
    LDA #60
tables_pal:
    STA fpsframes
    RTS
.endregion

