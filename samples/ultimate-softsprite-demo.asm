; ==========================================
; Ultimate software sprites: up to 100 multicolor balls in a bitmap
; ==========================================
; A software sprite engine: the balls are not VIC sprites but pixels drawn into
; a double buffered multicolor bitmap (160x200). The VIC's 8 hardware sprites
; give 3 colors each and need a multiplexer past 8; software sprites have no
; such limit, only the CPU time, and that is what the turbo of the
; C64 Ultimate / Ultimate 64 gives.
;
; Colors: a multicolor bitmap cell shows 4 colors: $D021 (%00), the two
; nibbles of its screen RAM (%01, %10) and its color RAM (%11). The ball's
; outline is an opaque %00 (black, by the mask only), its highlight %11
; (white, the color RAM everywhere): only the body needs a color of its own.
; A cell has two such slots, so two balls of different colors share a cell
; without a clash: the first one drawn takes %10, the second %01 (the ball is
; stored with its body in both, sp_claim picks per cell, the draw switches the
; data per column and cell row). A clash is left only where three or more
; balls meet in one 4x8 cell. Who has which slot in this frame: two slot maps
; per buffer at $C000-$CFFF holding a frame stamp, so they need no clearing.
; The background uses only %00 and %11 (white stars), the screen RAM under it
; does not matter and needs no restore.
;
; The engine, per frame, into the back buffer:
;   1. restore the bytes under the balls drawn there two frames ago,
;      in reverse order (sp_restore)
;   2. move the balls (bouncing in 0-150 x 0-176)
;   3. draw them: save the bytes under, AND mask, ORA data (sp_draw);
;      the ball is stored shifted by 0-3 pixels, so no shifting at runtime;
;      the colors first into the screen RAM of its cells (sp_claim)
;   4. the raster IRQ shows the back buffer in the lower border (no tearing)
; Buffer 0: bank 1, screen $4000, bitmap $6000; buffer 1: bank 2, screen
; $8000, bitmap $A000 (BASIC ROM off, $01 = $36). Save areas $2000 / $4400,
; 48 bytes per ball.
;
; Turbo: on a C64 Ultimate / Ultimate 64 with the turbo registers on (F2 menu
; -> U64 Specific Settings -> Turbo Control = C64U / U64 Turbo Registers; the
; Ultimate emulator run mode of VA turns it on by itself) the demo starts at
; 40 MHz (the .turbo_set macro, badline timing off) with 100 balls. Without
; the turbo it does not start, it only says what to turn on.
; Keys: + / - = 10 balls more / less, SPACE = next speed (1, 2, 4, 8, 16,
; 32, 40, 64 MHz). The bottom line shows MHz, frames per second and balls.
; At 1 MHz one ball costs about 5000 cycles: 100 balls would take ~25 frames.

* = $0801

.const MAXSPR = 100
.const XMAX = 150
.const YMAX = 176
.const IRQ_LINE = 250
; zero page
.const scr = $FB
.const fp = $FD
.const dst = $02

    JMP init

.region Init
init:
    SEI
    LDA #$00
    STA $D020
    STA $D021
    STA $D015
    LDA #$01
    STA $CC
; 40 MHz: speed index 13, badline timing off (the CPU does not stop in the
; badlines: 100 balls need it at 40 MHz for 50 frames per second).
; .turbo_check: are the turbo registers on, and does the speed run yet (the
; firmware holds the CPU at 1 MHz for about a second after it starts a
; program)? Z = 1: no.
.turbo_set 13, 1
.turbo_check
    LBEQ no_turbo
    LDA #$01
    STA turbo
    LDA #MAXSPR
    STA count
    LDA #6
    STA spos
    LDA #13
    STA speed
    JMP turbo_done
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
turbo_done:
; the font from the character ROM: screen codes 0-63
    LDA #$33
    STA $01
    LDX #$00
copy_font:
    LDA $D000,X
    STA font,X
    LDA $D100,X
    STA font+256,X
    INX
    BNE copy_font
; BASIC ROM off: the CPU reads the bitmap at $A000
    LDA #$36
    STA $01
    LDX #$60
    JSR fill_bitmap
    LDX #$A0
    JSR fill_bitmap
    LDX #$40
    JSR fill_screen
    LDX #$80
    JSR fill_screen
    JSR fill_color
; both buffers' slot maps empty, stamps from 1
    LDA #$00
    STA back
    JSR set_back
    JSR clear_maps
    LDA #$01
    STA back
    JSR set_back
    JSR clear_maps
; multicolor bitmap, bank 1 shown, back buffer = 1
    LDA #$3B
    STA $D011
    LDA #$18
    STA $D016
    LDA #$08
    STA $D018
    LDA $DD00
    AND #$FC
    ORA #$02
    STA $DD00
    LDA #$01
    STA back
    JSR set_back
    LDA #$7F
    STA $DC0D
    LDA $DC0D
    LDA #<irq
    STA $0314
    LDA #>irq
    STA $0315
    LDA #IRQ_LINE
    STA $D012
    LDA #$01
    STA $D01A
    STA $D019
    CLI
.endregion

.region Main loop
main_loop:
    JSR restore_all
    JSR keys
    JSR move_all
    JSR draw_all
    JSR status
    INC loops
    LDA #$01
    STA flip_req
wait_flip:
    LDA flip_req
    BNE wait_flip
    LDA back
    EOR #$01
    STA back
    JSR set_back
    JMP main_loop

; the back buffer's addresses
set_back:
    LDX back
    LDA bm_tab,X
    STA bmbase
    LDA scr_tab,X
    STA scrbase
    LDA map_tab,X
    STA mapbase
    LDA sav_tab,X
    STA savbase
    LDA off_tab,X
    STA bufoff
    LDA bank_tab,X
    STA bankbits
    RTS
.endregion

.region Keys
keys:
    JSR $FFE4
    CMP #$2B
    BEQ key_more
    CMP #$2D
    BEQ key_less
    CMP #$20
    BEQ key_speed
    RTS
key_more:
    LDA count
    CMP #MAXSPR
    BCS key_done
    ADC #10
    STA count
    RTS
key_less:
    LDA count
    CMP #11
    BCC key_done
    SBC #10
    STA count
key_done:
    RTS
key_speed:
    LDA turbo
    BEQ key_done
    LDX spos
    INX
    CPX #8
    BCC key_speed_set
    LDX #$00
key_speed_set:
    STX spos

; spos -> $D031 (only with the turbo registers)
set_speed:
    LDX spos
    LDA speed_list,X
    STA speed
    LDA turbo
    BEQ set_speed_done
    LDA speed
    ORA #$80
    STA $D031
set_speed_done:
    RTS
.endregion

.region Engine
; restore the back buffer: the balls drawn into it, last first
restore_all:
    LDX back
    LDA drawn,X
    BEQ restore_done
    STA idx
restore_loop:
    DEC idx
    LDA idx
    STA pi
    CLC
    ADC bufoff
    TAY
    LDA oldx,Y
    STA px
    LDA oldy,Y
    STA py
    JSR sp_restore
    LDA idx
    BNE restore_loop
restore_done:
    RTS

; bounce: a step out of the range turns the speed round
move_all:
    LDX count
    DEX
move_loop:
    LDA sx,X
    CLC
    ADC sdx,X
    CMP #XMAX+1
    BCC move_x
    LDA sdx,X
    EOR #$FF
    CLC
    ADC #$01
    STA sdx,X
    CLC
    ADC sx,X
move_x:
    STA sx,X
    LDA sy,X
    CLC
    ADC sdy,X
    CMP #YMAX+1
    BCC move_y
    LDA sdy,X
    EOR #$FF
    CLC
    ADC #$01
    STA sdy,X
    CLC
    ADC sy,X
move_y:
    STA sy,X
    DEX
    BPL move_loop
    RTS

; draw the balls, the positions kept for the restore. A new stamp marks the
; color slots taken in this frame (no clearing of the slot maps per frame).
draw_all:
    LDX back
    INC stamps,X
    BNE draw_stamp
    LDA #$01
    STA stamps,X
    JSR clear_maps
    LDX back
draw_stamp:
    LDA stamps,X
    STA stamp
    LDA #$00
    STA idx
draw_loop:
    LDX idx
    STX pi
    TXA
    CLC
    ADC bufoff
    TAY
    LDA sx,X
    STA px
    STA oldx,Y
    LDA sy,X
    STA py
    STA oldy,Y
    JSR sp_draw
    INC idx
    LDA idx
    CMP count
    BNE draw_loop
    LDX back
    STA drawn,X
    RTS

; the back buffer's slot maps, empty
clear_maps:
    LDA #$00
    STA scr
    LDA mapbase
    STA scr+1
    LDX #8
    LDA #$00
    TAY
clear_maps_page:
    STA (scr),Y
    INY
    BNE clear_maps_page
    INC scr+1
    DEX
    BNE clear_maps_page
    RTS

; px, py, pi -> the mask / save operands, the data of shift px & 3 in both
; body slots, xl/xh, yy, rows
sp_prep:
    LDA px
    AND #$03
    TAY
    LDA mask_lo,Y
    STA dm0+1
    STA dm1+1
    STA dm2+1
    LDA mask_hi,Y
    STA dm0+2
    STA dm1+2
    STA dm2+2
    LDA data_a_lo,Y
    STA da_lo
    LDA data_a_hi,Y
    STA da_hi
    LDA data_b_lo,Y
    STA db_lo
    LDA data_b_hi,Y
    STA db_hi
    LDY pi
    LDA savlo,Y
    STA ds0+1
    STA ds1+1
    STA ds2+1
    STA r_save+1
    LDA savhi,Y
    CLC
    ADC savbase
    STA ds0+2
    STA ds1+2
    STA ds2+2
    STA r_save+2
; byte column (px / 4) * 8
    LDA px
    AND #$FC
    ASL
    STA xl
    LDA #$00
    ROL
    STA xh
    LDA py
    STA yy
    LDA #16
    STA rows
    RTS

; (scr) = the bitmap byte of line yy at the ball's column
sp_line:
    LDY yy
    LDA rowlo,Y
    CLC
    ADC xl
    STA scr
    LDA rowhi,Y
    ADC xh
    CLC
    ADC bmbase
    STA scr+1
    LDY #$00
    RTS

; The color slots of the cells that hold body pixels (bodymap, 3 x 3 cells
; from px/4, py/8): the body takes %10 if no other ball has it in this frame,
; else %01; with both taken (a third ball in the cell) it takes %10 over.
; The screen RAM nibble gets the body color, vmap says which data the draw
; uses in each cell: 0 = %10, 1 = %01.
sp_claim:
    LDA #$00
    LDX #8
claim_clear:
    STA vmap,X
    DEX
    BPL claim_clear
    LDA px
    AND #$03
    TAX
    LDA py
    AND #$07
    TAY
    LDA bodymap_lo,X
    CLC
    ADC mul9,Y
    STA bm_chk+1
    LDA bodymap_hi,X
    ADC #$00
    STA bm_chk+2
    LDA py
    LSR
    LSR
    LSR
    STA cell_r0
    LDA px
    LSR
    LSR
    STA cell_c0
    LDA pi
    AND #$0F
    TAX
    LDA ballcol,X
    STA blo
    ASL
    ASL
    ASL
    ASL
    STA bhi
    LDA #$00
    STA cr
    STA kidx
claim_row:
    LDA cell_r0
    CLC
    ADC cr
    TAY
    LDA srowlo,Y
    STA scr
    STA fp
    STA dst
    LDA srowhi,Y
    CLC
    ADC scrbase
    STA scr+1
    LDA srowhi,Y
    CLC
    ADC mapbase
    STA fp+1
    CLC
    ADC #$04
    STA dst+1
    LDY cell_c0
    LDA #3
    STA ccnt
claim_col:
    LDX kidx
bm_chk:
    LDA $FFFF,X
    BEQ claim_next
    LDA (fp),Y
    CMP stamp
    BEQ claim_b
    LDA stamp
    STA (fp),Y
claim_a:
    LDA (scr),Y
    AND #$F0
    ORA blo
    STA (scr),Y
    JMP claim_next
claim_b:
    LDA (dst),Y
    CMP stamp
    BEQ claim_a
    LDA stamp
    STA (dst),Y
    LDA (scr),Y
    AND #$0F
    ORA bhi
    STA (scr),Y
    LDA #$01
    STA vmap,X
claim_next:
    INC kidx
    INY
    DEC ccnt
    BNE claim_col
    INC cr
    LDA cr
    CMP #3
    BNE claim_row
    RTS

; the data operand of each column for cell row cr: the %10 or the %01 body
sp_patch:
    LDA cr
    ASL
    ADC cr
    TAY
    LDA vmap,Y
    BNE patch0_b
    LDA da_lo
    STA dd0+1
    LDA da_hi
    STA dd0+2
    JMP patch1
patch0_b:
    LDA db_lo
    STA dd0+1
    LDA db_hi
    STA dd0+2
patch1:
    LDA vmap+1,Y
    BNE patch1_b
    LDA da_lo
    STA dd1+1
    LDA da_hi
    STA dd1+2
    JMP patch2
patch1_b:
    LDA db_lo
    STA dd1+1
    LDA db_hi
    STA dd1+2
patch2:
    LDA vmap+2,Y
    BNE patch2_b
    LDA da_lo
    STA dd2+1
    LDA da_hi
    STA dd2+2
    RTS
patch2_b:
    LDA db_lo
    STA dd2+1
    LDA db_hi
    STA dd2+2
    RTS

; save the bytes under, AND mask, ORA data; X = line * 3 + column of the
; shifted ball, the 3 columns unrolled (bitmap offsets 0, 8, 16)
sp_draw:
    JSR sp_prep
    JSR sp_claim
    LDA #$00
    STA cr
    JSR sp_patch
    LDX #$00
draw_row:
    TXA
    BEQ draw_line
    LDA yy
    AND #$07
    BNE draw_line
    INC cr
    JSR sp_patch
draw_line:
    JSR sp_line
    LDA (scr),Y
ds0:
    STA $FFFF,X
dm0:
    AND $FFFF,X
dd0:
    ORA $FFFF,X
    STA (scr),Y
    INX
    LDY #$08
    LDA (scr),Y
ds1:
    STA $FFFF,X
dm1:
    AND $FFFF,X
dd1:
    ORA $FFFF,X
    STA (scr),Y
    INX
    LDY #$10
    LDA (scr),Y
ds2:
    STA $FFFF,X
dm2:
    AND $FFFF,X
dd2:
    ORA $FFFF,X
    STA (scr),Y
    INX
    INC yy
    DEC rows
    BNE draw_row
    RTS

sp_restore:
    JSR sp_prep
    LDX #$00
restore_row:
    JSR sp_line
    CLC
restore_col:
r_save:
    LDA $FFFF,X
    STA (scr),Y
    INX
    TYA
    ADC #$08
    TAY
    CPY #24
    BNE restore_col
    INC yy
    DEC rows
    BNE restore_row
    RTS
.endregion

.region Status line
; "40MHZ 50FPS 100SPR" into the last character row of the back buffer,
; every character 2 cells wide
status:
    LDA speed
    ASL
    TAX
    LDA mhz_text,X
    STA stat
    LDA mhz_text+1,X
    STA stat+1
    LDA fps
    LDX #6
    JSR two_digits
    LDA count
    LDX #12
    JSR three_digits
    LDA #$00
    STA dst
    LDA bmbase
    CLC
    ADC #$1E
    STA dst+1
    LDA #$00
    STA idx
status_char:
    LDX idx
    LDA #$00
    STA fp+1
    LDA stat,X
    ASL
    ROL fp+1
    ASL
    ROL fp+1
    ASL
    ROL fp+1
    CLC
    ADC #<font
    STA fp
    LDA fp+1
    ADC #>font
    STA fp+1
    LDY #$00
status_row:
    LDA (fp),Y
    PHA
    AND #$0F
    TAX
    LDA expand,X
    STA tmp
    PLA
    LSR
    LSR
    LSR
    LSR
    TAX
    LDA expand,X
    STA (dst),Y
    TYA
    ORA #$08
    TAY
    LDA tmp
    STA (dst),Y
    TYA
    AND #$07
    TAY
    INY
    CPY #$08
    BNE status_row
    LDA dst
    CLC
    ADC #16
    STA dst
    BCC status_next
    INC dst+1
status_next:
    INC idx
    LDA idx
    CMP #18
    BNE status_char
    RTS

; A (0-199) -> three digit screen codes at stat+X, a space for no hundreds
three_digits:
    LDY #$20
    CMP #100
    BCC three_rest
    SBC #100
    LDY #$31
three_rest:
    PHA
    TYA
    STA stat,X
    PLA
    INX

; A (0-99) -> two digit screen codes at stat+X
two_digits:
    LDY #$30
two_tens:
    CMP #10
    BCC two_units
    SBC #10
    INY
    JMP two_tens
two_units:
    ORA #$30
    STA stat+1,X
    TYA
    STA stat,X
    RTS
.endregion

.region Raster IRQ
; shows the back buffer once a frame is ready; FPS once a second
irq:
    LDA #$FF
    STA $D019
    LDA flip_req
    BEQ irq_count
    LDA $DD00
    AND #$FC
    ORA bankbits
    STA $DD00
    LDA #$00
    STA flip_req
irq_count:
    INC ticks
    LDA ticks
    CMP #50
    BNE irq_done
    LDA #$00
    STA ticks
    LDA loops
    STA fps
    LDA #$00
    STA loops
irq_done:
    JMP $EA31
.endregion

.region Setup
; X = bitmap page: black, 128 white stars in lines 0-191
fill_bitmap:
    STX scr+1
    STX dst+1
    LDA #$00
    STA scr
    STA dst
    LDX #32
    TAY
fill_zero:
    STA (scr),Y
    INY
    BNE fill_zero
    INC scr+1
    DEX
    BNE fill_zero
    LDX #127
fill_star:
    LDA star_lo,X
    STA scr
    LDA star_hi,X
    CLC
    ADC dst+1
    STA scr+1
    LDA star_v,X
    STA (scr),Y
    DEX
    BPL fill_star
    RTS

; X = screen page: cleared, the balls write their colors into it
fill_screen:
    STX scr+1
    LDA #$00
    STA scr
    LDX #4
    TAY
fill_screen_page:
    STA (scr),Y
    INY
    BNE fill_screen_page
    INC scr+1
    DEX
    BNE fill_screen_page
    RTS

; color RAM: white (%11 = stars, highlights and the status line)
fill_color:
    LDA #$01
    LDX #$00
fill_color_loop:
    STA $D800,X
    STA $D900,X
    STA $DA00,X
    STA $DB00,X
    INX
    BNE fill_color_loop
    RTS
.endregion

.region Data
bm_tab:
.byte $60, $A0
; slot maps: %10 at $C000 / $C800, %01 $400 above
map_tab:
.byte $C0, $C8
scr_tab:
.byte $40, $80
sav_tab:
.byte $20, $44
off_tab:
.byte $00, MAXSPR
; $DD00 bits: bank 1 = %10, bank 2 = %01
bank_tab:
.byte $02, $01
mask_lo:
.byte <spr_mask, <(spr_mask+48), <(spr_mask+96), <(spr_mask+144)
mask_hi:
.byte >spr_mask, >(spr_mask+48), >(spr_mask+96), >(spr_mask+144)
bodymap_lo:
.byte <bodymap, <(bodymap+72), <(bodymap+144), <(bodymap+216)
bodymap_hi:
.byte >bodymap, >(bodymap+72), >(bodymap+144), >(bodymap+216)
mul9:
.byte 0, 9, 18, 27, 36, 45, 54, 63
; the body as %10 / as %01
data_a_lo:
.byte <spr_data_a, <(spr_data_a+48), <(spr_data_a+96), <(spr_data_a+144)
data_a_hi:
.byte >spr_data_a, >(spr_data_a+48), >(spr_data_a+96), >(spr_data_a+144)
data_b_lo:
.byte <spr_data_b, <(spr_data_b+48), <(spr_data_b+96), <(spr_data_b+144)
data_b_hi:
.byte >spr_data_b, >(spr_data_b+48), >(spr_data_b+96), >(spr_data_b+144)
; speed indexes of 1, 2, 4, 8, 16, 32, 40, 64 MHz
speed_list:
.byte $00, $01, $03, $05, $09, $0C, $0D, $0F
; MHz of each speed index, as screen codes
mhz_text:
.byte $20, $31, $20, $32, $20, $33, $20, $34, $20, $36, $20, $38, $31, $30, $31, $32
.byte $31, $34, $31, $36, $32, $30, $32, $34, $33, $32, $34, $30, $34, $38, $36, $34
; the ball, shifted by 0-3 pixels: 4 x 48 bytes, 3 bytes per line; the outline is black
spr_mask:
.byte $FC, $3F, $FF, $F0, $0F, $FF, $C0, $03, $FF, $C0, $03, $FF, $00, $00, $FF, $00
.byte $00, $FF, $00, $00, $FF, $00, $00, $FF, $00, $00, $FF, $00, $00, $FF, $00, $00
.byte $FF, $C0, $03, $FF, $C0, $03, $FF, $F0, $0F, $FF, $FC, $3F, $FF, $FF, $FF, $FF
.byte $FF, $0F, $FF, $FC, $03, $FF, $F0, $00, $FF, $F0, $00, $FF, $C0, $00, $3F, $C0
.byte $00, $3F, $C0, $00, $3F, $C0, $00, $3F, $C0, $00, $3F, $C0, $00, $3F, $C0, $00
.byte $3F, $F0, $00, $FF, $F0, $00, $FF, $FC, $03, $FF, $FF, $0F, $FF, $FF, $FF, $FF
.byte $FF, $C3, $FF, $FF, $00, $FF, $FC, $00, $3F, $FC, $00, $3F, $F0, $00, $0F, $F0
.byte $00, $0F, $F0, $00, $0F, $F0, $00, $0F, $F0, $00, $0F, $F0, $00, $0F, $F0, $00
.byte $0F, $FC, $00, $3F, $FC, $00, $3F, $FF, $00, $FF, $FF, $C3, $FF, $FF, $FF, $FF
.byte $FF, $F0, $FF, $FF, $C0, $3F, $FF, $00, $0F, $FF, $00, $0F, $FC, $00, $03, $FC
.byte $00, $03, $FC, $00, $03, $FC, $00, $03, $FC, $00, $03, $FC, $00, $03, $FC, $00
.byte $03, $FF, $00, $0F, $FF, $00, $0F, $FF, $C0, $3F, $FF, $F0, $FF, $FF, $FF, $FF
; the body as %10
spr_data_a:
.byte $00, $00, $00, $02, $80, $00, $0B, $E0, $00, $0B, $E0, $00, $2F, $A8, $00, $2E
.byte $A8, $00, $2A, $A8, $00, $2A, $A8, $00, $2A, $A8, $00, $2A, $A8, $00, $2A, $A8
.byte $00, $0A, $A0, $00, $0A, $A0, $00, $02, $80, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $A0, $00, $02, $F8, $00, $02, $F8, $00, $0B, $EA, $00, $0B
.byte $AA, $00, $0A, $AA, $00, $0A, $AA, $00, $0A, $AA, $00, $0A, $AA, $00, $0A, $AA
.byte $00, $02, $A8, $00, $02, $A8, $00, $00, $A0, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $28, $00, $00, $BE, $00, $00, $BE, $00, $02, $FA, $80, $02
.byte $EA, $80, $02, $AA, $80, $02, $AA, $80, $02, $AA, $80, $02, $AA, $80, $02, $AA
.byte $80, $00, $AA, $00, $00, $AA, $00, $00, $28, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $0A, $00, $00, $2F, $80, $00, $2F, $80, $00, $BE, $A0, $00
.byte $BA, $A0, $00, $AA, $A0, $00, $AA, $A0, $00, $AA, $A0, $00, $AA, $A0, $00, $AA
.byte $A0, $00, $2A, $80, $00, $2A, $80, $00, $0A, $00, $00, $00, $00, $00, $00, $00
; the body as %01
spr_data_b:
.byte $00, $00, $00, $01, $40, $00, $07, $D0, $00, $07, $D0, $00, $1F, $54, $00, $1D
.byte $54, $00, $15, $54, $00, $15, $54, $00, $15, $54, $00, $15, $54, $00, $15, $54
.byte $00, $05, $50, $00, $05, $50, $00, $01, $40, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $50, $00, $01, $F4, $00, $01, $F4, $00, $07, $D5, $00, $07
.byte $55, $00, $05, $55, $00, $05, $55, $00, $05, $55, $00, $05, $55, $00, $05, $55
.byte $00, $01, $54, $00, $01, $54, $00, $00, $50, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $14, $00, $00, $7D, $00, $00, $7D, $00, $01, $F5, $40, $01
.byte $D5, $40, $01, $55, $40, $01, $55, $40, $01, $55, $40, $01, $55, $40, $01, $55
.byte $40, $00, $55, $00, $00, $55, $00, $00, $14, $00, $00, $00, $00, $00, $00, $00
.byte $00, $00, $00, $00, $05, $00, $00, $1F, $40, $00, $1F, $40, $00, $7D, $50, $00
.byte $75, $50, $00, $55, $50, $00, $55, $50, $00, $55, $50, $00, $55, $50, $00, $55
.byte $50, $00, $15, $40, $00, $15, $40, $00, $05, $00, $00, $00, $00, $00, $00, $00
; bitmap offset of each line 0-191
rowlo:
.byte $00, $01, $02, $03, $04, $05, $06, $07, $40, $41, $42, $43, $44, $45, $46, $47
.byte $80, $81, $82, $83, $84, $85, $86, $87, $C0, $C1, $C2, $C3, $C4, $C5, $C6, $C7
.byte $00, $01, $02, $03, $04, $05, $06, $07, $40, $41, $42, $43, $44, $45, $46, $47
.byte $80, $81, $82, $83, $84, $85, $86, $87, $C0, $C1, $C2, $C3, $C4, $C5, $C6, $C7
.byte $00, $01, $02, $03, $04, $05, $06, $07, $40, $41, $42, $43, $44, $45, $46, $47
.byte $80, $81, $82, $83, $84, $85, $86, $87, $C0, $C1, $C2, $C3, $C4, $C5, $C6, $C7
.byte $00, $01, $02, $03, $04, $05, $06, $07, $40, $41, $42, $43, $44, $45, $46, $47
.byte $80, $81, $82, $83, $84, $85, $86, $87, $C0, $C1, $C2, $C3, $C4, $C5, $C6, $C7
.byte $00, $01, $02, $03, $04, $05, $06, $07, $40, $41, $42, $43, $44, $45, $46, $47
.byte $80, $81, $82, $83, $84, $85, $86, $87, $C0, $C1, $C2, $C3, $C4, $C5, $C6, $C7
.byte $00, $01, $02, $03, $04, $05, $06, $07, $40, $41, $42, $43, $44, $45, $46, $47
.byte $80, $81, $82, $83, $84, $85, $86, $87, $C0, $C1, $C2, $C3, $C4, $C5, $C6, $C7
rowhi:
.byte $00, $00, $00, $00, $00, $00, $00, $00, $01, $01, $01, $01, $01, $01, $01, $01
.byte $02, $02, $02, $02, $02, $02, $02, $02, $03, $03, $03, $03, $03, $03, $03, $03
.byte $05, $05, $05, $05, $05, $05, $05, $05, $06, $06, $06, $06, $06, $06, $06, $06
.byte $07, $07, $07, $07, $07, $07, $07, $07, $08, $08, $08, $08, $08, $08, $08, $08
.byte $0A, $0A, $0A, $0A, $0A, $0A, $0A, $0A, $0B, $0B, $0B, $0B, $0B, $0B, $0B, $0B
.byte $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D
.byte $0F, $0F, $0F, $0F, $0F, $0F, $0F, $0F, $10, $10, $10, $10, $10, $10, $10, $10
.byte $11, $11, $11, $11, $11, $11, $11, $11, $12, $12, $12, $12, $12, $12, $12, $12
.byte $14, $14, $14, $14, $14, $14, $14, $14, $15, $15, $15, $15, $15, $15, $15, $15
.byte $16, $16, $16, $16, $16, $16, $16, $16, $17, $17, $17, $17, $17, $17, $17, $17
.byte $19, $19, $19, $19, $19, $19, $19, $19, $1A, $1A, $1A, $1A, $1A, $1A, $1A, $1A
.byte $1B, $1B, $1B, $1B, $1B, $1B, $1B, $1B, $1C, $1C, $1C, $1C, $1C, $1C, $1C, $1C
; save area offset of each sprite (48 bytes each)
savlo:
.byte $00, $30, $60, $90, $C0, $F0, $20, $50, $80, $B0, $E0, $10, $40, $70, $A0, $D0
.byte $00, $30, $60, $90, $C0, $F0, $20, $50, $80, $B0, $E0, $10, $40, $70, $A0, $D0
.byte $00, $30, $60, $90, $C0, $F0, $20, $50, $80, $B0, $E0, $10, $40, $70, $A0, $D0
.byte $00, $30, $60, $90, $C0, $F0, $20, $50, $80, $B0, $E0, $10, $40, $70, $A0, $D0
.byte $00, $30, $60, $90, $C0, $F0, $20, $50, $80, $B0, $E0, $10, $40, $70, $A0, $D0
.byte $00, $30, $60, $90, $C0, $F0, $20, $50, $80, $B0, $E0, $10, $40, $70, $A0, $D0
.byte $00, $30, $60, $90
savhi:
.byte $00, $00, $00, $00, $00, $00, $01, $01, $01, $01, $01, $02, $02, $02, $02, $02
.byte $03, $03, $03, $03, $03, $03, $04, $04, $04, $04, $04, $05, $05, $05, $05, $05
.byte $06, $06, $06, $06, $06, $06, $07, $07, $07, $07, $07, $08, $08, $08, $08, $08
.byte $09, $09, $09, $09, $09, $09, $0A, $0A, $0A, $0A, $0A, $0B, $0B, $0B, $0B, $0B
.byte $0C, $0C, $0C, $0C, $0C, $0C, $0D, $0D, $0D, $0D, $0D, $0E, $0E, $0E, $0E, $0E
.byte $0F, $0F, $0F, $0F, $0F, $0F, $10, $10, $10, $10, $10, $11, $11, $11, $11, $11
.byte $12, $12, $12, $12
; font bits -> multicolor %11 pixels
expand:
.byte $00, $03, $0C, $0F, $30, $33, $3C, $3F, $C0, $C3, $CC, $CF, $F0, $F3, $FC, $FF
; start positions and speeds
sx:
.byte $89, $7F, $5A, $2C, $05, $7A, $70, $85, $4A, $34, $8D, $67, $6F, $11, $7E, $7D
.byte $3D, $24, $56, $46, $67, $91, $6D, $48, $0D, $76, $56, $6C, $53, $03, $3A, $0B
.byte $34, $8C, $51, $62, $5C, $12, $22, $36, $17, $35, $62, $44, $58, $7C, $71, $21
.byte $42, $4A, $3D, $07, $8C, $5D, $7D, $6F, $11, $71, $72, $79, $7D, $66, $7F, $1C
.byte $2D, $3E, $27, $3D, $73, $01, $8A, $8C, $51, $07, $96, $24, $65, $2B, $36, $56
.byte $93, $92, $29, $33, $29, $57, $91, $13, $78, $34, $86, $57, $14, $82, $86, $8E
.byte $41, $15, $44, $2A
sy:
.byte $5F, $43, $51, $49, $84, $AC, $19, $84, $0A, $6B, $A4, $6B, $7E, $54, $46, $AC
.byte $18, $32, $5E, $26, $2A, $7D, $77, $54, $76, $9D, $2F, $3D, $45, $79, $79, $48
.byte $87, $5D, $76, $AA, $AF, $8C, $19, $49, $8C, $97, $A3, $2B, $16, $2A, $96, $48
.byte $08, $23, $33, $8B, $08, $49, $3A, $7E, $83, $48, $0A, $1C, $52, $65, $2C, $4A
.byte $58, $1F, $89, $50, $1D, $04, $7A, $AA, $7D, $03, $A2, $32, $85, $23, $6E, $38
.byte $23, $96, $9B, $A9, $08, $60, $6C, $A8, $83, $09, $09, $14, $A9, $4C, $01, $20
.byte $32, $4E, $7E, $9B
sdx:
.byte $01, $FE, $FF, $01, $FE, $FE, $FF, $02, $FE, $01, $02, $FE, $FF, $01, $FE, $01
.byte $FF, $01, $02, $02, $FF, $FF, $FE, $FE, $FF, $FF, $FF, $FE, $02, $01, $01, $01
.byte $01, $FE, $02, $FE, $01, $02, $FF, $01, $02, $02, $FE, $02, $FE, $02, $02, $FE
.byte $01, $02, $FF, $FF, $01, $FF, $02, $01, $01, $01, $02, $01, $FF, $01, $FE, $FF
.byte $FE, $02, $FE, $FE, $FE, $FE, $01, $01, $FE, $01, $FF, $FE, $01, $FF, $FE, $FF
.byte $02, $02, $FF, $FE, $02, $FF, $02, $FE, $02, $01, $FF, $01, $FF, $FE, $01, $02
.byte $01, $FF, $01, $02
sdy:
.byte $02, $FD, $03, $02, $FD, $FD, $02, $03, $FD, $03, $FE, $FF, $03, $FD, $02, $03
.byte $01, $FF, $FE, $FF, $FF, $01, $FF, $02, $03, $FF, $FE, $03, $FE, $02, $FE, $02
.byte $01, $FF, $FE, $02, $01, $FE, $FD, $01, $03, $FF, $FE, $FE, $02, $01, $01, $03
.byte $FE, $FD, $02, $FD, $FF, $02, $03, $FF, $FE, $02, $03, $03, $FF, $FD, $FD, $02
.byte $FE, $FD, $02, $03, $FF, $FD, $FD, $03, $01, $02, $01, $02, $03, $03, $01, $FD
.byte $FF, $FE, $03, $FE, $FE, $03, $FF, $03, $02, $FE, $01, $FF, $01, $03, $02, $FF
.byte $03, $03, $02, $FF
; the cells with body pixels: 4 shifts x 8 line phases x 3 x 3 cells
bodymap:
.byte $01, $01, $00, $01, $01, $00, $00, $00, $00, $01, $01, $00, $01, $01, $00, $00
.byte $00, $00, $01, $01, $00, $01, $01, $00, $00, $00, $00, $01, $01, $00, $01, $01
.byte $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00
.byte $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $00
.byte $00, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $00, $00
.byte $00, $01, $01, $00, $01, $01, $00, $00, $00, $00, $01, $01, $00, $01, $01, $00
.byte $00, $00, $00, $01, $01, $00, $01, $01, $00, $00, $01, $00, $01, $01, $00, $01
.byte $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $00, $01
.byte $00, $01, $01, $00, $01, $01, $00, $00, $00, $00, $01, $01, $00, $01, $01, $00
.byte $01, $01, $01, $01, $01, $01, $00, $00, $00, $01, $01, $01, $01, $01, $01, $00
.byte $00, $00, $01, $01, $01, $01, $01, $01, $00, $00, $00, $01, $01, $01, $01, $01
.byte $01, $00, $01, $00, $00, $01, $00, $01, $01, $01, $00, $01, $00, $00, $01, $00
.byte $01, $01, $01, $00, $01, $00, $00, $01, $00, $01, $01, $01, $01, $01, $01, $00
.byte $00, $00, $01, $01, $01, $01, $01, $01, $00, $01, $01, $00, $01, $01, $00, $00
.byte $00, $00, $01, $01, $00, $01, $01, $00, $00, $00, $00, $01, $01, $00, $01, $01
.byte $00, $00, $00, $00, $01, $01, $00, $01, $01, $00, $01, $00, $00, $01, $01, $00
.byte $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01, $01, $00, $01
.byte $00, $00, $01, $01, $00, $01, $01, $00, $00, $00, $00, $01, $01, $00, $01, $01
; the body color of each ball (by index & 15)
ballcol:
.byte $02, $07, $0D, $0E, $0A, $03, $08, $04, $0F, $05, $0C, $06, $09, $07, $0D, $0A
; screen RAM offset of each cell row 0-25
srowlo:
.byte $00, $28, $50, $78, $A0, $C8, $F0, $18, $40, $68, $90, $B8, $E0, $08, $30, $58
.byte $80, $A8, $D0, $F8, $20, $48, $70, $98, $C0, $E8
srowhi:
.byte $00, $00, $00, $00, $00, $00, $00, $01, $01, $01, $01, $01, $01, $02, $02, $02
.byte $02, $02, $02, $02, $03, $03, $03, $03, $03, $03
; the stars of the background: bitmap offset and pixel
star_lo:
.byte $CB, $75, $BD, $86, $03, $89, $8B, $D8, $84, $4D, $E8, $29, $23, $96, $A9, $ED
.byte $23, $B7, $FF, $F2, $EA, $02, $7A, $57, $B0, $3D, $66, $96, $CC, $A6, $DF, $91
.byte $49, $DA, $FF, $2E, $37, $F8, $D6, $89, $C9, $CA, $49, $13, $A0, $27, $B5, $F9
.byte $69, $A1, $86, $15, $2C, $FB, $16, $62, $22, $82, $DE, $2F, $22, $25, $31, $A6
.byte $FE, $B6, $F0, $F3, $01, $67, $2D, $25, $16, $D5, $26, $04, $CC, $AC, $CA, $4D
.byte $D3, $FE, $FA, $D0, $FC, $80, $D9, $57, $2E, $7B, $B9, $48, $40, $AE, $12, $A2
.byte $E2, $18, $3E, $E7, $D9, $D1, $A2, $73, $AE, $8D, $07, $56, $D1, $D1, $03, $79
.byte $9E, $52, $7E, $11, $A8, $1E, $F6, $69, $39, $57, $53, $6E, $AF, $6F, $10, $34
star_hi:
.byte $11, $0F, $02, $09, $0F, $03, $0B, $06, $1D, $01, $02, $1B, $00, $13, $1D, $18
.byte $14, $03, $0E, $12, $02, $02, $14, $05, $02, $03, $18, $0F, $09, $15, $05, $19
.byte $0C, $0B, $19, $1B, $02, $1C, $02, $09, $07, $08, $00, $0C, $0A, $03, $1C, $0A
.byte $14, $10, $11, $10, $10, $17, $15, $01, $0E, $12, $16, $0D, $1D, $10, $0D, $13
.byte $0A, $0A, $0E, $12, $11, $1C, $14, $10, $1B, $05, $0A, $0D, $12, $0F, $16, $17
.byte $13, $19, $16, $01, $1A, $14, $1A, $08, $09, $01, $16, $15, $02, $06, $0E, $08
.byte $0B, $01, $1A, $07, $02, $08, $01, $01, $04, $13, $0B, $11, $1C, $0B, $01, $0F
.byte $17, $03, $04, $08, $00, $13, $0C, $1A, $07, $16, $12, $0E, $06, $19, $07, $14
star_v:
.byte $0C, $0C, $C0, $30, $C0, $30, $30, $0C, $03, $03, $C0, $C0, $0C, $30, $0C, $C0
.byte $0C, $0C, $0C, $0C, $03, $03, $C0, $0C, $03, $30, $C0, $0C, $30, $0C, $0C, $C0
.byte $03, $03, $03, $03, $0C, $03, $0C, $30, $C0, $0C, $03, $C0, $03, $30, $03, $0C
.byte $C0, $0C, $30, $0C, $0C, $30, $03, $03, $0C, $0C, $0C, $30, $03, $03, $30, $0C
.byte $30, $0C, $30, $03, $03, $03, $0C, $0C, $0C, $0C, $C0, $C0, $0C, $0C, $03, $03
.byte $C0, $0C, $0C, $30, $30, $30, $C0, $30, $C0, $03, $0C, $C0, $03, $C0, $03, $30
.byte $03, $30, $03, $0C, $C0, $03, $03, $C0, $03, $30, $0C, $03, $C0, $30, $03, $03
.byte $C0, $0C, $0C, $C0, $30, $0C, $30, $03, $0C, $C0, $0C, $30, $03, $30, $0C, $0C
; the status line, screen codes: "40MHZ 50FPS 100SPR"
stat:
.byte $20, $31, $0D, $08, $1A, $20, $30, $30, $06, $10, $13, $20, $20, $32, $30, $13, $10, $12
.endregion

.region Variables
turbo:
.byte $00
spos:
.byte $00
speed:
.byte $00
count:
.byte 20
back:
.byte $00
bmbase:
.byte $00
savbase:
.byte $00
scrbase:
.byte $00
mapbase:
.byte $00
stamp:
.byte $00
; slot map stamp of buffer 0 / 1
stamps:
.byte $00, $00
cell_r0:
.byte $00
cell_c0:
.byte $00
kidx:
.byte $00
ccnt:
.byte $00
cr:
.byte $00
blo:
.byte $00
bhi:
.byte $00
da_lo:
.byte $00
da_hi:
.byte $00
db_lo:
.byte $00
db_hi:
.byte $00
; data slot of the 3 x 3 cells: 0 = %10, 1 = %01
vmap:
.fill 9, $00
bufoff:
.byte $00
bankbits:
.byte $00
flip_req:
.byte $00
ticks:
.byte $00
loops:
.byte $00
fps:
.byte $00
idx:
.byte $00
pi:
.byte $00
px:
.byte $00
py:
.byte $00
xl:
.byte $00
xh:
.byte $00
yy:
.byte $00
rows:
.byte $00
tmp:
.byte $00
; balls drawn into buffer 0 / 1
drawn:
.byte $00, $00
; positions drawn into buffer 0 (0-99) and 1 (100-199)
oldx:
.fill 2*MAXSPR, $00
oldy:
.fill 2*MAXSPR, $00
; character ROM copy, screen codes 0-63
font:
.fill 512, $00
.endregion

.assert * <= $2000, "the code runs into the save areas at $2000"
.assert $2000 + MAXSPR*48 <= $4000, "save area 0 runs into the screen at $4000"
.assert $4400 + MAXSPR*48 <= $6000, "save area 1 runs into the bitmap at $6000"
