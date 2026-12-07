# Bundled knowledge base

`node scripts/build-knowledge.mjs [--from <C64AssemblyExpert checkout>]` fills this folder with the text files of the
C64 Assembly Expert knowledge base (github.com/zstarczali/C64AssemblyExpert, pinned commit in the script): the index
(`index-template.md`), the Codebase64 wiki pages and the notes of the reference books and sites. The PDFs themselves
and the download scripts are left out.

The AI assistant (`www/ai-agent.js`, Rust `src-tauri/src/ai_kb.rs`) searches and reads it with its `kb_*` tools. The
Release workflow runs the script before `tauri build`; the folder is bundled as the `knowledge/` resource. A folder set
in the AI settings overrides it; a debug build also finds a `C64AssemblyExpert` checkout next to the VA repository.
Everything here except this README is gitignored.
