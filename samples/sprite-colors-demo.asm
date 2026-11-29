* = $0801
; ==========================================
; Sprite colours per frame
; ==========================================
; sprite-colors.bin was saved by the Sprite Editor: 8 frames of a pulsing
; disc, every frame with its own sprite colour. The 64th (unused) byte of
; every sprite holds that colour, as SpritePad does:
;   bits 0-3 = sprite colour ($D027+n), bit 7 = multicolor ($D01C)
; Multicolor 1 / 2 ($D025 / $D026) and the background are shared by all
; sprites and are not in the .bin: the program sets them.
;
; The program reads the colour byte of every frame into a table, then
; animates the 8 hardware sprites, each one frame ahead of the previous:
; on every step the sprite pointer ($07F8+n) and the colour ($D027+n) change.
; ==========================================

SPR = $2000                 ; the sprite data, aligned to 64
FRAMES = 8
SPEED = 5                   ; raster frames per animation step

.region Init
.set_border $00
.set_bg $00
    LDA #$0E
    STA $0286
    JSR $E544
.text 2, 1, "sprite editor: colour per frame"
.text 2, 3, "the 64th byte of every sprite in the"
.text 2, 4, "saved .bin = colour (bits 0-3)"
.text 2, 5, "and the multicolor flag (bit 7)"
.text 2, 20, "pointer $07f8+n and colour $d027+n"
.text 2, 21, "change with every frame"
.endregion

.region Read the colours
; colors[f] = byte 63 of frame f = SPR + f * 64 + 63
    LDA #<(SPR+63)
    STA $FB
    LDA #>(SPR+63)
    STA $FC
    LDX #$00
    LDY #$00
read_col:
    LDA ($FB),Y
    STA colors,X
    CLC
    LDA $FB
    ADC #$40
    STA $FB
    BCC read_next
    INC $FC
read_next:
    INX
    CPX #FRAMES
    BNE read_col
.endregion

.region Sprites
; the multicolor flag of the first frame decides the mode of all sprites
    LDA colors
    AND #$80
    BEQ hires
    LDA #$FF
    STA $D01C
    LDA #$0B
    STA $D025               ; multicolor 1
    LDA #$01
    STA $D026               ; multicolor 2
hires:
    LDX #$00
sprite_pos:
    TXA
    ASL
    TAY
    LDA spr_x,X
    STA $D000,Y
    LDA #$8C
    STA $D001,Y
    INX
    CPX #$08
    BNE sprite_pos
    LDA #$00
    STA $D010
    STA $D017
    STA $D01D
    LDA #$FF
    STA $D015
.endregion

.region Animation
main:
    LDA $D012
    CMP #$F8
    BNE main
    DEC delay
    BNE main
    LDA #SPEED
    STA delay
    INC tick
    LDX #$00
anim:
    TXA
    CLC
    ADC tick
    AND #FRAMES-1
    TAY                     ; Y = the frame of sprite X
    CLC
    ADC #(SPR/64)
    STA $07F8,X             ; sprite pointer
    LDA colors,Y
    AND #$0F
    STA $D027,X             ; sprite colour of the frame
    INX
    CPX #$08
    BNE anim
    JMP main
.endregion

.region Data
delay:
.byte SPEED
tick:
.byte $00
colors:
.byte $00, $00, $00, $00, $00, $00, $00, $00
spr_x:
.byte 36, 64, 92, 120, 148, 176, 204, 232
.endregion

.incbin "sprite-colors.bin", $2000
