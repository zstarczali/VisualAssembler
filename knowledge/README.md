# Bundled knowledge base

`node scripts/build-knowledge.mjs [--from <C64AssemblyExpert checkout>]` fills this folder with the text files of the
C64 Assembly Expert knowledge base (github.com/zstarczali/C64AssemblyExpert, pinned commit in the script): the index
(`index-template.md`), the Codebase64 wiki pages and the notes of the reference books and sites. The PDFs themselves
and the download scripts are left out. `languages/` holds VA's other languages: the UltimateBasic manual, its examples
and the UB templates (`ultimatebasic/`) and the VMA manual (`vma/`): from `--ub` / `--vma`, else the `../UltimateBasic` / `../VMA` checkout next to the VA repository, else the commit `src-tauri/Cargo.lock` builds, and the
Oscar64 C help, the C64 library headers of `tools/oscar64/include` (run `scripts/build-tools.mjs` first) and the C
templates (`oscar64/`); sources are wrapped into `.md` files, and a section about them is appended to the index.

The AI assistant (`www/ai-agent.js`, Rust `src-tauri/src/ai_kb.rs`) searches and reads it with its `kb_*` tools. The
Release workflow runs the script before `tauri build`; the folder is bundled as the `knowledge/` resource. A folder set
in the AI settings overrides it; a debug build also finds a `C64AssemblyExpert` checkout next to the VA repository.
Everything here except this README is gitignored.
