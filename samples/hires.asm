*=$1000

HiresOn()
ClearHires($2000)
HiresColors($0400, $10)   // fehér pixel, fekete háttér

mainloop:

jmp mainloop

rts


.macro HiresOn() {
// HIRES bitmap bekapcsolása – nem törli a memóriát
        lda #$3b        // $D011: BMM=1, ECM=0, RSEL=1, DEN=1
        sta $d011
        lda #$08        // $D016: MCM=0, 40 oszlopos mód
        sta $d016
        lda #$18        // $D018: képernyőtár $0400, bitmap $2000
        sta $d018
}

// 8000 bájt törlése: 32 sáv × 250 bájt, X = 250..1
.macro ClearHires(base) {
        lda #$00
        ldx #250
!:
        .for (var p=0; p<32; p++) {
                sta base + p*250 - 1,x
        }
        dex
        bne !-
}

// Hires színek: felső 4 bit = pixel, alsó 4 bit = háttér
.macro HiresColors(screen, color) {
        lda #color
        ldx #250
!:
        .for (var p=0; p<4; p++) {
                sta screen + p*250 - 1,x
        }
        dex
        bne !-
}