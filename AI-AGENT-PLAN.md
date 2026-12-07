# AI fejlesztő ágens a VA-ban — terv

Cél: a felhasználó egy prompttal irányítja a fejlesztést. Az AI a saját API-kulccsal (Claude / ChatGPT / DeepSeek)
kódot ír, fordít, javít és futtat a VA-ban, később grafikát, sprite-ot, karakterkészletet, map-et, pályát és zenét is
készít a beépített szerkesztőkbe. A C64 tudást a C64 Assembly Expert skill (rendszerprompt + tudásbázis) adja.

## Döntések (2026-12-07)

| Kérdés | Döntés |
|--------|--------|
| MVP | **Kód-ágens**; az asset-eszközök utána, fázisonként |
| Működés | **Ágens jóváhagyással**: tool-use ciklus, minden fájlírás előtt diff + Elfogad / Elvet, visszavonható |
| Szolgáltatók | **Anthropic, OpenAI, DeepSeek** (a DeepSeek OpenAI-kompatibilis adapterrel) |
| Kulcs tárolása | **Config fájl** (`cfg["ai"]`), a JS soha nem kapja vissza a kulcsot |
| C64 tudás | **C64 Assembly Expert** rendszerprompt + tudásbázis-kereső eszközök |

## Architektúra

```
JS (www/ai-agent.js, _ai*)            Rust (src-tauri/src/ai/)
 chat panel, jóváhagyás, eszközök  ⇄  ai_chat(turn) → szolgáltató-adapter (reqwest, stream)
 a VA meglévő függvényeivel           kulcs a configból, kb_* tudásbázis-eszközök
```

- **Az ágens-ciklus a JS-ben fut**: a VA-eszközök (fordítás, fülek, szerkesztők) mind a JS-ben vannak. A Rust egy
  „egy kör” hívást ad: üzenetlista + eszközdefiníciók be, szöveg-stream + eszközhívások ki (`ai-stream` esemény).
- **Szolgáltató-adapterek** (`ai/anthropic.rs`, `ai/openai.rs`): közös belső formátum
  (`{role, content: [text | tool_use | tool_result]}`) ↔ Messages API / Chat Completions. DeepSeek = OpenAI adapter
  más base URL-lel. Anthropicnál prompt caching a rendszerpromptra és az eszközlistára.
- **Kulcs**: `cfg["ai"] = {provider, model, keys: {anthropic, openai, deepseek}, baseUrls, maxSteps}`. Commandok:
  `ai_get_settings` (a kulcsok helyett csak `hasKey`), `ai_set_key(provider, key)`, `ai_set_settings`, `ai_test(provider)`,
  `ai_chat(payload)`, `ai_cancel(id)`.
- **Költség / korlát**: tokenszám a válaszból, összesítés munkamenetenként a panelen; `maxSteps` (alap 25) az önálló
  lépések száma egy promptra; Stop gomb.

## C64 Assembly Expert integráció

- **Rendszerprompt** = a VA saját része (eszközök, projekt-típusok, VMA / UB / C nyelv röviden, jóváhagyási szabályok) +
  a `C64AssemblyExpert/agent/system-prompt.md` (a Kick Assembler alapértelmezés helyett: „a projekt assemblere”).
- **Tudásbázis beépítve**: `scripts/build-knowledge.mjs` a `../C64AssemblyExpert/knowledge`-ből a `knowledge/` mappába
  másolja a szöveges fájlokat (index, `pages/*.txt`, PDF `.notes.md`, URL notes; PDF nem), gitignore-olt, Tauri resource
  `"../knowledge/": "knowledge/"`, mint a `tools/`. A Beállításokban felülírható útvonal (`aiKnowledgePath`).
- **Eszközök (Rust, gyors)**:
  - `kb_index()` → az `index-template.md` (a modell ebből választ forrást; cache-elhető része a promptnak),
  - `kb_search(query, limit)` → rangsorolt találatok (fájlnév + címsorok + szövegtalálat, szótöredékekkel), részlettel,
  - `kb_read(path, offset, lines)` → fájlrészlet, csak a tudásbázison belül.
- A modell a válaszban megnevezi a forrást (a skill 2. szabálya), a panel a `knowledge/...` hivatkozást kattinthatóvá teszi.

## Eszközök a kód-ágenshez (1. fázis)

Olvasás (jóváhagyás nélkül):
- `project_info` — projekt fajtája (asm / ub / c / blokk), assembler (VMA / ACME / R65), indítófájl, fájllista
- `read_file(path, from?, to?)`, `list_files(dir?)`, `search_files(regex)`
- `open_tabs` / `active_editor` — a nyitott fülek, kurzor, kijelölés
- `build()` — fordítás az aktuális módban (`_vmaAnalyze` / `_ubCompileTarget` / `_oscBuild` / ACME / R65): hibák
  fájl:sor-ral, méret, szegmensek, memóriatérkép röviden, címkék
- `lint()` — peephole tippek, UB lint, ZP-ütközések
- `read_memory(addr, len)` / `screenshot()` — a beépített C64-ből futás után (a képernyő PNG-ként a látó modelleknek)
- `kb_index`, `kb_search`, `kb_read`

Írás (diff + jóváhagyás, „Mindet elfogad ebben a körben” kapcsolóval):
- `write_file(path, content)`, `edit_file(path, old, new)` (egyedi találat, mint az `edit_version`), `create_file`,
  `delete_file` (mindig külön kérdez)
- `new_project(kind, name, template?)` (a `_templateCreateProject`-en át)

Futtatás (jóváhagyás nélkül, de a panel mutatja):
- `run(mode = "vice", cycles?)` — beépített C64 (`_w64Run`), opcionális leállítás N ciklus / mp után + képernyőkép

Az írások a fül szerkesztőjébe mennek (mentetlen állapot, a VA undo-ja él), lemezre a felhasználó ment; Git projektben
a panel ajánl egy commitot a feladat végén.

## Felület

- Jobb oldali dokkolható panel `#ai-panel` (a projektpanel tükre), eszköztár-gomb `#ai-btn`, gyorsbillentyű Ctrl+I.
- Üzenetfolyam: szöveg (markdown), eszközhívás-kártyák (összecsukható: build eredmény, diff, képernyőkép),
  jóváhagyó kártya a diffel (a meglévő `_vcDiffHtml` nézet), token / költség sor, Stop.
- Szolgáltató + modell választó a panel fejlécében; Beállítások → új **AI** fül: kulcsok (maszkolva, Teszt gomb),
  base URL, max lépés, tudásbázis útvonala.
- Beszélgetések projektenként a `<név>.proj.user` mellett: `<név>.ai.json` (nem commitolandó; a `.gitignore`-ba ajánlja).
- i18n: `ai*` kulcsok mind a 7 nyelven.

## Állapot

**1. fázis kész (2026-12-07):** `src-tauri/src/ai.rs` (adapterek, `ai_chat` stream az `ai-stream` eseménnyel, `ai_cancel`,
`ai_list_models`, beállítások), `src-tauri/src/ai_kb.rs` (`ai_kb_*`, `ai_fs_list/read/search`), `www/ai-agent.js` (`_ai*`:
ciklus, eszközök, chat ablak), `scripts/build-knowledge.mjs` → `knowledge/` resource, i18n `ai*` mind a 7 nyelven,
tesztek `tests/ai-agent.test.js` + Rust `ai::tests`, `ai_kb::tests`. Eltérések a tervtől: az ablak nem dokkolt panel, hanem
nem modális, mozgatható, méretezhető `#ai-dialog` (eszköztár `#ai-btn` a Beépített C64 előtt); a beállítások az ablakban
vannak (fogaskerék), nem a Beállítások dialógusban; a beszélgetés egyelőre a `localStorage`-ban (`c64va-ai-chat`), nem
projektenként. Anthropicnál adaptive thinking (`display: summarized`), `output_config.effort`, prompt caching,
`eager_input_streaming`, `fallbacks: "default"` (Opus 5.x / Sonnet 5.5 / Fable 5.1+; 400-nál egyszer újra nélkülük).

**2. fázis kész (2026-12-07):** `edit_file` (egyedi `old_text` → `new_text`, `replace_all`) és `write_file` (új fájl / teljes
tartalom): jóváhagyó kártya a szálban (`_aiConfirmChange`: a Verziókezelés diff-nézete, `_vcLineDiff` + `_vcDiffHtml`;
Elfogad / Elvet, „Mindet elfogad ennél a promptnál” = `_ai.autoApprove`, a Stop elvet), elfogadva **lemezre** ír
(`ai_fs_write`, `inside_new`: a projektmappán belül, új mappával is), a nyitott fül újratöltődik (`_vcReloadTabsFromDisk`,
C fülnél `_osc.files`), új forrásfájl a nyitott projektbe kerül (`_aiAddToProject`, a `.proj` mentve), a kártyán
Visszaállít (`_aiAddRevert`). Eltérés a tervtől: nem a szerkesztőbe ír mentetlenül, mert az include-okat a fordító a
lemezről olvassa; a mentetlen fül-tartalom a diff alapja, és az elfogadással az is mentődik (a kártya jelzi). `.vas` és
`.proj` nem írható. `build` (`buildRunPrgForCurrentMode`, hibák sorral; UB-nél `_ubLastResult`), `run` (fordítás +
beépített C64 `_w64StartPrg`, N mp várakozás, képernyőkép PNG + képernyőszöveg / színek / videómód `_aiC64Text`),
`screenshot`, `read_memory` (`_w64Peek`). Képek: a tool_result `images` mezője, a kérésben csak a legutóbbi 2
(`_aiRequestMessages`), a `localStorage`-ba nem kerülnek. Még nincs: `lint`, `delete_file`, `new_project`.

**3. fázis, első rész (2026-12-07):** asset-fájlok pixelsorokból / rajzparancsokból, előnézetes jóváhagyással
(`_aiConfirmChange` `preview`), elfogadás után „Megnyitás a szerkesztőben” gomb (`_aiOpenAsset`; a szerkesztők modálisak,
ezért nem nyílnak maguktól): `make_sprites` (64 bájt / frame, 63. bájt = szín | $80, mint a sprite szerkesztő / SpritePad;
`_aiSprites`), `make_charset` (8 bájt / karakter, `_aiCharset`), `make_bitmap` (rajzparancsok: clear, pixel, line, rect,
circle, ellipse, polygon, pixels → multicolor Koala 10003 B vagy hires $2000 + képernyő 9002 B, cellánkénti színválasztás
és ütközésszámlálás, `_aiBitmap` / `_aiDraw`), `read_asset` (sprite / karakterkészlet vissza pixelsorokká). Színek
0–15 vagy név (`_aiColor`). Rust: `ai_fs_bin_get` / `ai_fs_bin_write`. Hátravan: map, level, SID, képgeneráló modell.
**Beállítások:** az AI beállítások a Beállítások ablak **AI** fülén (`#hw-settings-tab-ai`, `#hw-settings-ai`), az AI ablak
fogaskereke oda nyit (`_aiShowSettings`); a régi `#ai-settings` panel megszűnt.

**3–4. fázis, második rész (2026-12-07):** `make_music` (hangszerek: hullámforma, ADSR, PW / PWM, vibrato, szűrő,
hard restart, arpeggio, a SID szerkesztő tábla-előbeállításai (`_SID_TABLE_PRESETS`: kick, snare, hihat…) vagy saját
tábla; 32 soros, 3 hangú patternek trackercellákkal „C-4 01 V30”, `===` = note off; song lista) → a SID szerkesztő `.bin`-je
(`_sidSerialize`) és kérésre a játszható lejátszó + dal forrás (`_sidExportAsmPlayable`, ACME-ben `_acmeFromVaAsm`);
a szerkesztő állapotát nem bántja (`_aiWithTune` csak a hívás idejére cseréli a globálisokat); „Megnyitás a szerkesztőben” =
`_sidApplyImportedTune`, ott meghallgatható. `make_screen`: 40×25 képernyőkód + színmemória (2000 B, mint a Map szerkesztő
„map-color” mentése, trailer nélkül), szövegsorok `{$nn}` kódokkal, színsorok hexában, téglalap-kitöltések, előnézet a C64
fonttal (`_c64RomDisplayChar`), megnyitás a Map szerkesztőben. Hátravan: Level szerkesztő, képgeneráló modell.

**Pálya, törlés, lint (2026-12-07):** `make_level` (a Level szerkesztő `lv-level` projektfájlja `_vaBuildBinWithMeta`-val:
képernyők a `make_screen` kódolójával, vertical / horizontal / grid elrendezés, `cells` slot → képernyő, objektumok
(start / enemy / item / door / exit / trigger, pixelben), karakter-attribútumok (solid / ladder / hazard / collect);
ellenőrzés a `_levelBuild`-del, a válasz a `LEVEL_*` címkéket sorolja; megnyitás `_lvLoadLevelFile`), `delete_file`
(Rust `ai_fs_delete`: csak fájl, `.proj` nem; nyitott fülön lévő fájlt nem töröl; kivétel a projektfából
`_aiRemoveFromProject`; szövegfájlnál „Visszaállítás”), `lint` (VMA: `_vmaTextInput` → `_vmaLiveNow` → hibák +
`_lintAsm`; UB: `_ubLint`; ACME / R65 / C: a build figyelmeztetéseire utal). Hátravan: új projekt létrehozása, képgeneráló modell.

**Új projekt (2026-12-07):** `list_templates` (`_templateList` / `_templateLoadList`) és `new_project` (kind vma / acme / ub / c,
sablon fájlnév szerint vagy az első, opcionális saját `main`, `location` alapból a `templateProjectLocation` / a nyitott projekt
mellé; jóváhagyás után a `_templateCreateProject(tpl, paths, { onError })` hozza létre és nyitja meg; ez a függvény most
paraméterezhető, a dialógus változatlanul az űrlapból hívja). Hátravan: képgeneráló modell (pl. OpenAI image → Hi-Res PNG import).

**Képgenerálás (2026-12-07):** `generate_image`: Rust `ai_generate_image(prompt, quality)` → OpenAI `POST /images/generations`
(a felhasználó OpenAI-kulcsa akkor is, ha a chat más szolgáltatón megy; modell a config `ai.imageModel`, alapból `gpt-image-1`,
Beállítások → AI `#ai-image-model`; 1536×1024, quality low / medium / high; kulcs nélkül `noOpenAiKey`) → PNG
(`createImageBitmap`) → 320×200 keret (fit / fill / stretch) → a Hi-Res szerkesztő PNG-átalakítója (`_hgPngConvert`, a
szerkesztő palettájával) → `_aiBitmapFromPix` (Koala .koa / hires .bin); a konvertált kép a tool-eredményben is visszamegy
a modellnek, `keep_png` = az eredeti kép mentése. A generálás a jóváhagyás előtt történik (fizetős), ezért a leírás csak kérésre engedi.

**Beállítások, haladás, előzmények (2026-12-07):** kulcsonként Ellenőrzés gomb (`_aiCheckKey`, `ai_list_models` a beírt kulccsal),
modell-comboboxok (`_aiModelOptions`, a chat fejlécében `#ai-model` is select; képmodell `kind: "image"`). Token-számláló:
`_ai.usage` beszélgetésenként (be / cache / ki / kontextus, `_aiRenderUsage`), futásonként `.ai-turn-usage` sor. Haladás:
`#ai-status` fázis (dolgozik / gondolkodik / válaszol / eszközhívás készül) · lépés n/max · eltelt idő · kapott karakterek
(`_aiRenderProgress`, 500 ms), pörgő jel + futó csík. Kimeneti korlát: Beállítások → AI `#ai-max-output` (config `ai.maxOutput`,
0 = automatikus: Anthropic 64000 / 32000, DeepSeek 32768 (reasoner 65536), ha a modell 400-zal elutasítja, 8192-vel újra és
megjegyzi: `deepseek_max_tokens`), `#ai-auto-continue` (`ai.autoContinue`, alapból 3): `max_tokens` leállásnál rejtett
(`context: true`) „folytasd” üzenettel megy tovább (`aiContinuing`). Új chat gomb felirattal (futás közben is: előbb leállít).
Előzmények: minden beszélgetés `<app config>/ai-chats/<id>.json` (`ai_chat_list` / `_load` / `_save` / `_delete`,
`_aiChatPersist` 800 ms-mal a `_aiSave` után), `#ai-history-btn` → `#ai-history` lista (cím = az első kérdés, dátum,
üzenetszám, a chat saját tokenjei), kattintás = betöltés a saját számlálójával, × = törlés. Az ablak helye
`c64va-ai-window` (`_aiWinApply` / `_aiWinSave`, a húzás végén), mérete `c64va-ai-size`, nyitottsága `c64va-ai-open`
(induláskor a modális dialógusok után nyílik újra).

**UltimateBasic és Oscar64 C (2026-12-07):** a `scripts/build-knowledge.mjs` a `knowledge/languages/` alá másolja a UB
kézikönyvet (`MANUAL.md`, a `Cargo.toml`-ban rögzített commitból: cargo checkout vagy klón, `--ub` / `UB_DIR`), a UB
példákat és a `templates/*.ub`-t, az `Oscar64 C Help.md`-t, a `tools/oscar64/include` C64-es fejléceit és a
`templates/*.c`-t (forrás → `.md` kódblokkal), és egy szakaszt fűz az indexhez. A rendszerprompt (statikus, cache-elhető):
„Programs go into files” (programot nem a chatbe; projekt nélkül előbb `new_project`, a kontextussor `project: none open`),
UB és Oscar64 C puska. Lint: UB = a fordító hibái (`compileUltimateBasic`) + `_ubLint`; C = `_aiLintC` (`buildOscar64Prg`
a szerkesztő szövegével, a diagnosztika a forrássorokkal; `.h` → a `.c`-n át). A VMA kézikönyv is bekerül (`languages/vma/VMA-Manual.md`,
a `vma` git-függőség commitjából, `--vma` / `VMA_DIR`) a `templates/*.asm`-mel. Automatikus tudásbázis-találatok
(`_aiKbHints`): minden kérésnél a VA maga keres (`aiKbSearch`, a munka nyelvének szavával: `_aiWorkLanguage`), az 5
találat (útvonal:sor, cím, rövid kivonat) + a nyelv kézikönyve rejtett blokkban a kérés elé kerül, így a ritkán kereső
modellek (DeepSeek) is látják. Csak-stub build (`$0801`, ≤ 14 bájt, SYS token): a build-üzenet figyelmeztet, hogy nem
fordult kód (rossz fájl / kikommentezve / hamis `.if`). A chat ablak háttere tömör (`--bg` + `--panel-bg` réteg).

## Fázisok

1. **Alap** — Rust adapterek + `ai_chat` stream, beállítások, chat panel, olvasó + KB eszközök (csak kérdez-felel).
2. **Kód-ágens** — írás jóváhagyással, `build` / `lint` / `run` / `screenshot`, önjavító ciklus a fordítási hibákra.
3. **Grafika** — `hires_set` (Koala / bitkép + színek, vagy PNG → `_hgPngImport` paletta-illesztéssel), `sprite_set`
   (frame-ek bájtjai vagy ASCII-rács), `charset_set`, `map_set`, `level_set` (Map képernyők + elrendezés + objektumok);
   mind a szerkesztő megnyitásával, és a betöltés egy visszavonható lépés. Képgeneráló modell (pl. OpenAI image) opcionálisan:
   kép → konvertálás a meglévő PNG-importtal.
4. **Zene** — `sid_set` (a SID szerkesztő dal-formátuma JSON-ban: hangszerek, patternek, song lista; `_sidApplyImportedTune`).
5. **Csiszolás** — több fájlra kiterjedő feladatlista („terv” lépések), költségkeret, helyi modellek (OpenAI-kompatibilis
   egyéni végpont, Ollama).

## Tesztek

- Rust: adapter (kérés-összeállítás + stream-feldolgozás rögzített válaszokkal), `kb_search` rangsor, `kb_read` útvonal-védelem.
- JS: `tests/ai-agent.test.js` — ál-szolgáltatóval végigjátszott ciklus (eszközhívás → jóváhagyás → build → javítás),
  diff-alkalmazás, i18n-kulcsok.
- Valódi hívás csak `#[ignore]` teszt kulccsal (`AI_TEST_KEY`).

## Nyitott kérdések

- Kell-e szerveroldali (c64va.pro) kulcs nélküli mód a támogatóknak? (Most: nem.)
- Képgenerálás melyik szolgáltatóval (3. fázis)?
