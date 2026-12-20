// @name UPIC picture (Ultimate)
// @name.hu UPIC kép (Ultimate)
// @category C (Oscar64)
// @category.hu C (Oscar64)
// @desc Shows a .upic picture (384×256, 16 colours, any colour on any pixel) from the Ultimate's USB drive, or a test pattern. C64 Ultimate / Ultimate 64, PAL or NTSC (NTSC shows the top 237 lines), turbo registers on. Uses the ultimate-uci-oscar64 library (GPLv3: so is the program when you distribute it).
// @desc.hu Egy .upic képet (384×256, 16 szín, bármely pixelen bármelyik) mutat az Ultimate USB-meghajtójáról, vagy tesztmintát. C64 Ultimate / Ultimate 64, PAL vagy NTSC (NTSC-n a felső 237 sor látszik), bekapcsolt turbóregiszterek. Az ultimate-uci-oscar64 könyvtárat használja (GPLv3: terjesztve a program is az).
// @defines NOFLOAT UII_UPIC_RELOC_COLS=20 UII_UPIC_RELOC_BASE=0xE000 UII_UPIC_GEN=upicgen
// @order 70
// {{PROJECT}}

// The picture fills $2400-$CFFF (byte columns 20-191) and $E000-$F3FF (columns 0-19), the generated
// line renderer $F400-; this program stays below $2400. The layout comes from the project's defines:
// UII_UPIC_RELOC_COLS=20, UII_UPIC_RELOC_BASE=0xE000, UII_UPIC_GEN=upicgen (Project settings).
#pragma region(main, 0x0880, 0x2400, , , {code, data, bss, heap, stack})
#pragma stacksize(512)
#pragma heapsize(16)
#pragma section(upicgen, 0)
#pragma region(upicgen, 0xf400, 0xfff0, , , {upicgen})

#include <stdio.h>
#include "ultimate_common_lib.h"
#include "ultimate_dos_lib.h"
#include "ultimate_turbo_lib.h"
#include "ultimate_upic_lib.h"

// saved with the Hi-Res editor (UPIC mode, Files > Save UPIC), copied to the USB drive
#define PICTURE "/usb0/picture.upic"

static char palette[48];

static void pattern(void)
{
    char y = 0;
    do
    {
        for (unsigned x = 0; x < 384; x++)
            uii_upic_plot(x, y, (char)((x / 24 + y / 16) & 15));
        y++;
    } while (y);
}

// The picture starts on raster line 25. All of its 256 rows fit in a PAL frame (312 lines) but not in
// an NTSC one (262 or 263): drawing on into the next frame would leave every second frame black.
static char visible_rows(void)
{
    char last = 0, line;

    while (!(*(volatile char *)0xd011 & 0x80)) ;
    for (;;)
    {
        line = *(volatile char *)0xd012;
        if (!(*(volatile char *)0xd011 & 0x80))
            break;
        last = line;                    // low byte of the last raster line
    }
    return last > 24 ? 0 : last + 231;  // 0 = all rows
}

int main(void)
{
    if (!uii_wait_for_uci(5))
    {
        puts("NO ULTIMATE COMMAND INTERFACE\n");
        return 1;
    }

    __asm { sei }
    *(volatile char *)0x01 = 0x35;      // RAM under the ROMs, I/O on
    uii_turbo_fast();
    uii_upic_init(UII_UPIC_AUTO);       // 64 MHz: every pixel, 48 MHz: 3 of 4

    if (uii_upic_load(PICTURE, palette, 0) == UII_UPIC_FILE_V13)
        uii_setpalette(palette);
    else
        pattern();

    uii_upic_set_window(0, visible_rows());

    for (;;)
        uii_upic_show_frame();          // left for your code here: about 18% of the frame on PAL, 9% on NTSC
}
