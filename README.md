<div align="center">

<h1>NoesisFlow</h1>

<p>
  <em>Noesis (νοήσις) · Pure Understanding × Effortless Reading Flow</em>
</p>

<p>
  <strong>AI-Native Open-Source ePub & Academic PDF Reader with a 3.5 KB Hand-Assembled WebAssembly SIMD128 Engine, True E-Ink Mode, Scan Enhancement, StarDict Support, Obsidian/Anki Export & Local Hybrid RAG Workbench</strong>
</p>

<p>
  <a href="README.md"><strong>English</strong></a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/WASM%20SIMD128-3.5%20KB%20Zero--Dep-654FF0?logo=webassembly&logoColor=white" alt="WASM SIMD128 3.5 KB" />
  <img src="https://img.shields.io/badge/Next.js-TypeScript-000000?logo=next.js&logoColor=white" alt="Next.js & TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D18%20(22%20LTS)-339933?logo=node.js&logoColor=white" alt="Node.js >=18" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Docker-informational" alt="Cross-Platform" />
  <img src="https://img.shields.io/badge/Privacy-100%25%20Local--First-2ea44f" alt="100% Local-First" />
</p>

<p>
  <a href="#-30-second-quick-start">Quick Start</a> ·
  <a href="#-key-features">Features</a> ·
  <a href="#-real-world-wasm-simd128-benchmarks">Benchmarks</a> ·
  <a href="#-architecture">Architecture</a> ·
  <a href="#-privacy--configuration-model">Privacy & Config</a> ·
  <a href="#-keyboard-shortcuts">Shortcuts</a>
</p>

<br />

<img src="docs/screenshots/hero-library.png" alt="NoesisFlow Flagship Library & Scholarly Dictionary" width="94%" />

</div>

<details open>
<summary><strong>📸 More Screenshots — E-Ink Mode · Dark AI Workbench · Global Command Palette (Ctrl+K)</strong></summary>
<br />

|                                   True Carta E-Ink Mode + Local Hybrid RAG                                    |                                 Dark Mode + 6 Scholarly Reading Lenses                                 |
| :-----------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------: |
| <img src="docs/screenshots/reading-eink.png" alt="NoesisFlow Carta E-Ink Mode & Hybrid RAG Knowledge Base" /> | <img src="docs/screenshots/dark-workbench.png" alt="NoesisFlow Dark Mode & AI Reading Lens Presets" /> |

<p align="center">
  <img src="docs/screenshots/command-palette.png" alt="NoesisFlow Global Ctrl+K Command Palette" width="84%" />
  <br />
  <sub><strong>Global Command Palette (<code>Ctrl+K</code>)</strong> — Jump to books, instant EN/FR/DE/ZH dictionary lookup &amp; workspace commands</sub>
</p>

</details>

---

## Why NoesisFlow?

Most web readers treat PDFs as an afterthought, choke when searching thousands of scholarly notes, or lock AI reading features behind cloud subscriptions. **NoesisFlow** evolves from the open-source foundation of Flow into an **AI-era deep reading workbench** — completely free, local-first, and engineered down to WebAssembly SIMD128 opcodes:

- **Zero-Backend, Zero-Telemetry**: Your books, highlights, knowledge bases, and API keys stay **100% on your device**.
- **True Binary Acceleration**: Hot paths (vector RAG Top-K, Okapi BM25 scoring, UTF-8 corpus search, PDF white-margin detection, scanned-PDF ink LUT enhancement, FNV-1a hashing) execute directly in a **3,596-byte hand-assembled WebAssembly SIMD128 binary** (`flow-engine-simd.wasm`, 11 kernels, with automatic scalar & JS fallbacks).
- **One-Click Local Launch**: Double-click `start.bat` (Windows) or run `./start.sh` (macOS / Linux / WSL) — Node check, `pnpm` bootstrap, dependency install, and browser auto-open handled automatically.

---

## ✨ Key Features

### 📖 Flagship ePub + Research-Grade PDF Engine

- **Unified Multi-Tab Workspace & URL-Synced Routes**: Read ePub and PDF books side by side with a 44 px top workspace bar, bookmarkable routes (`/read/<id>?page=<N>`) that survive refresh and Browser Back/Forward, non-destructive **1-Click Home Library** (`Alt+H`), **Zen Focus Mode** (`Alt+Z`), and global **Command Palette** (`Ctrl+K`).
- **KOReader / Sioyek / Zotero-Class PDF Reading**:
  - Horizontal paged & vertical scroll modes, single-page / dual-page spread, smooth zoom (`Ctrl+Wheel` / pinch / fit-width / fit-page), and **Per-Book PDF Settings Persistence** (remembers zoom, fit, spread, rotation, crop, and scan settings individually per book).
  - **WASM Smart Margin Auto-Crop & Scan Enhancement**: Detects ink bounding boxes in `< 1 ms`, and runs a 256-entry WASM LUT (`rgba_apply_lut_inplace`, ~9 ms / 14 MB page) to darken faded scanned ink and clip gray/watermarked paper backgrounds.
  - **Visual Page Browser (`G`)**: Lazy-rendered thumbnail grid with page/range filtering, annotation badges, and 1-click jump with jump-back history (`Alt+←`).
  - **Rock-Solid Selection, Highlights & Area Snip**: PDF.js v6 Chromium/Safari selection stabilization (zero jump-to-bottom twitching), persistent color highlights & notes, region snipping, hand-pan tool (`Esc` to exit), and reading-position jump-back.
  - **Offline CJK Font & WASM Decoders**: Bundled `pdfjs-cmaps` and `pdfjs-wasm` ensure scanned & CJK academic PDFs render accurately offline.

### 📰 True Carta-Style E-Ink Mode & Adaptive Themes

- **Zero-Flash E-Ink Theme**: Matte warm paper (`#f2efe9`) + high-contrast ink (`#1c1b19`) across the entire shell, ePubs, and PDFs with 1-click toggle from the top bar or Command Palette.
- **Instant Light / Dark / System Switching**: GPU-accelerated dark-paper mode for PDFs without main-thread stalls, plus custom typography and reading themes.

### ⚡ 3.5 KB Hand-Assembled WebAssembly SIMD128 Engine (11 Kernels)

Compiled directly from [apps/reader/scripts/build-wasm.mjs](apps/reader/scripts/build-wasm.mjs) with **zero Rust/C++ toolchain dependencies**, isolating **3 linear-memory arenas**:

1. **Vector Matrix Arena**: Persistent flat `Float32` embedding matrix executing `batch_normalize_f32`, `batch_dot_f32`, and fused `hybrid_topk_f32` (`f32x4` SIMD128).
2. **Scratch Compute Arena**: Branchless `f32x4` Okapi `bm25_score_batch_f32`, `detect_content_bbox_rgba` smart crop, `rgba_apply_lut_inplace` scan ink darkening & dewatermarking, dark/e-ink pixel transforms, and `fnv1a_hash_u32`.
3. **Persistent UTF-8 Text Arena**: `ripgrep`-style dual-byte `utf8_find_simd` & `batch_search_utf8_simd` scanning **16 bytes/cycle (~6 GB/s)** with zero per-query GC allocations.

### 📚 Zero-Parse `.fdict` Scholarly Dictionaries + Custom StarDict Importer

Pre-packaged with **2,972 bilingual academic entries** and **1,128 cross-references**, compiled into a custom 16-byte-aligned `.fdict` v2 binary format with lazy per-entry UTF-8 decoding and sub-millisecond WASM SIMD128 full-text search:

- **_An Introductory Dictionary of Lacanian Psychoanalysis_** (Dylan Evans, 185 entries, EN/FR/DE/ZH)
- **_Dictionary of Western Philosophy: English-Chinese_** (Nicholas Bunnin & Yu Jiyuan, 2,787 entries, EN/ZH)
- **Custom Offline Dictionary Importer (StarDict / JSON / CSV / TSV)**: Import standard **StarDict** (`.ifo` + `.idx` + `.dict` / `.dict.dz` with native `DecompressionStream` gzip decompression), **JSON**, or **CSV/TSV** glossaries into IndexedDB — automatically indexed into the **WASM SIMD128 text arena** for `< 1 ms` lookup, `Ctrl+K` search, and AI translation grounding.
- **Context-Aware Domain Disambiguation (`< 0.5 ms`)**: Automatically infers whether you are reading Psychoanalysis vs Western Philosophy from your System Prompt preset, book title, and surrounding page vocabulary — dynamically prioritizing the right dictionary entry and guiding AI translation disambiguation without losing cross-disciplinary comparisons.

### 🗂 Obsidian Markdown, Anki Flashcards & Vocabulary Notebook

- **1-Click Obsidian `.md` Export**: Export book annotations & saved vocabulary with clean YAML frontmatter, `[[wikilink]]` key terms, chapter-grouped blockquotes, highlight color tags, and notes.
- **1-Click Anki `.tsv` Flashcard Export**: Generates Anki 2.1.54+ direct-import TSV decks (`#separator:tab`, `#html:true`, `#tags column:3`) from both highlights and saved dictionary terms.
- **Built-in Vocabulary / Term Notebook**: Star any term directly from the selection dictionary popup or sidebar to save its definition and passage quote into IndexedDB.

### 🧠 Local-First Hybrid RAG Knowledge Base

- **Zero-Setup IndexedDB Default + Optional SQLite Folder Sync**: Works immediately in every modern browser (Chrome, Edge, Firefox, Safari) with optional local `knowledge.db` persistence.
- **Multi-Format Structure-Aware Ingestion**: Import **PDF, ePub, Markdown, TXT, pasted notes**, or **1-click import directly from your Library**.
- **Works 100% Offline (No Embedding API Required)**: Run instant local **Okapi BM25** keyword retrieval out of the box, then upgrade any KB in-place with 1 click to **Hybrid Vector + BM25 WASM SIMD128** retrieval whenever an Embedding API is configured.
- **Live Retrieval Sandbox & Chunk Inspector**: Test queries live, filter by tag groups, inspect/edit/delete individual chunks, and cancel long indexing jobs cleanly via `AbortSignal`.

### 🤖 Academic AI Workbench & Flexible Multi-Provider Routing

- **6 Built-In Scholarly System Prompt Presets**: _Lacanian Psychoanalysis_, _Freudian Metapsychology & Clinic_, _Continental Philosophy_, _Close Text Exegesis_, _Socratic-Hegelian Dialectic_, and _General_ — plus customizable prompts.
- **Decoupled Chat & Embedding Providers**: Mix and match any OpenAI-compatible provider (**OpenAI**, **DeepSeek**, **Alibaba DashScope / 阿里百炼**, **Ollama** local LLMs, **LM Studio**, **OpenRouter**, etc.) with built-in connection testing.
- **Pinnable, Draggable Multi-Tab AI Popup**: Streaming selection translation, AI explanation, and offline dictionary run in independent cached tabs — switch to Dictionary or Explain while Translation keeps streaming in the background with zero reset, drag the popup anywhere, or pin it open while reading. Also includes concurrent full-page translation, page summarization, whole-book **Book Chat**, and a **Retrieval Evaluation Panel**.

---

## 📊 Real-World WASM SIMD128 Benchmarks

Measured on Node.js / V8 against pure JavaScript baselines using the actual production binaries (`flow-engine-simd.wasm` + `.fdict` v2 dictionaries):

| Workload                                                                   | Pure JS Baseline | NoesisFlow Binary / WASM SIMD128 |                        Speedup |
| -------------------------------------------------------------------------- | ---------------: | -------------------------------: | -----------------------------: |
| Dual-Dictionary Full-Text Search (`"结扣点"`, 2,972 entries / ~6 MB UTF-8) |         24.31 ms |                      **1.30 ms** |                        **19×** |
| Dual-Dictionary Full-Text Search (`"phenomenology"`, 2,972 entries)        |         18.14 ms |                      **0.96 ms** |                        **19×** |
| Dual-Dictionary Full-Text Search (`"dasein"` / `"康德"`)                   |   9.84 / 9.71 ms |               **0.68 / 0.72 ms** |                    **13×–15×** |
| RAG Okapi BM25 Scoring (10,000 chunks × 50 terms, `f32x4`)                 |         11.05 ms |                      **0.58 ms** |                      **19.2×** |
| RAG Fused Hybrid Cosine + Keyword Top-K                                    |         21.40 ms |                      **4.26 ms** |                       **5.0×** |
| Binary `.fdict` v2 Dictionary Load vs JSON Parse (0 body heap allocs)      |         12.86 ms |                      **5.87 ms** | **2.2×** (6.4×–8.6× less JSON) |
| Raw UTF-8 SIMD Substring Throughput (4.2 MB buffer)                        |                — |          **0.70 ms (~6.0 GB/s)** |                 **16 B/cycle** |

> Reproduce WASM benchmarks anytime with zero external compilers: `pnpm --filter @flow/reader build:wasm`

---

## 🏗 Architecture

```mermaid
flowchart LR
  UI["Next.js + React Workspace<br/>(Home Library · ePub · PDF · E-Ink · Ctrl+K)"]
  WASM["flow-engine-simd.wasm (3.5 KB)<br/>3 Isolated Linear Memory Arenas"]
  A1["Arena 1: Vector Matrix<br/>f32x4 Cosine + Hybrid Top-K"]
  A2["Arena 2: Scratch Compute<br/>f32x4 BM25 · Crop BBox · FNV-1a"]
  A3["Arena 3: UTF-8 Text Corpus<br/>16 B/cycle SIMD Substring Search"]
  FDICT[".fdict v2 Binary Dictionaries<br/>Lazy UTF-8 Decode · 2,972 Entries"]
  KB["Local Knowledge Base<br/>IndexedDB + Optional SQLite WASM"]
  AI["Direct-to-Provider AI<br/>OpenAI · DeepSeek · DashScope · Ollama"]

  UI --> WASM
  WASM --> A1
  WASM --> A2
  WASM --> A3
  FDICT -->|"Direct byte copy"| A3
  KB -->|"Embeddings & TFs"| A1
  KB -->|"Okapi BM25"| A2
  UI -->|"Browser-direct HTTPS<br/>(local API key only)"| AI
```

---

## 🚀 30-Second Quick Start

### Prerequisites

- **[Node.js](https://nodejs.org/) 18+** (**Node.js 22 LTS** recommended)
- `pnpm` is **bootstrapped automatically** via Corepack / npm by the launch scripts.

### Option 1: One-Click Launch Scripts (Recommended)

**Windows** — Double-click `start.bat` or run in terminal:

```bat
start.bat
```

**macOS / Linux / WSL**:

```bash
./start.sh
```

_(If downloaded as a `.zip` without executable bit, run `chmod +x start.sh && ./start.sh`.)_

> **Want maximum production speed?** Pass `--prod` to either script (`start.bat --prod` or `./start.sh --prod`) to build the SWC-minified production bundle and launch on `http://localhost:7127`.

What the one-click script does automatically:

- Checks Node.js version (`>= 18`)
- Bootstraps `pnpm` cleanly via Corepack (no global `sudo` permission issues)
- Copies `apps/reader/.env.local.example` → `apps/reader/.env.local` if missing (never overwrites your existing config)
- Installs workspace dependencies (`pnpm install`)
- Starts `@flow/reader` on **http://localhost:7127** and opens your browser only after the server responds ready

### Option 2: Manual CLI

```bash
git clone https://github.com/Ivoripuion/NoesisFlow.git
cd NoesisFlow
pnpm install
pnpm dev:reader
# Open http://localhost:7127
```

### Option 3: Docker Compose

```bash
docker compose up --build
# Open http://localhost:7127
```

_(No manual `.env.local` required to boot the container.)_

---

## 🔐 Privacy & Configuration Model

NoesisFlow strictly separates **shareable public presets** from **private personal credentials & reading data**:

| Category                                       | Storage Location                                           | Published to GitHub? | Notes                                                           |
| ---------------------------------------------- | ---------------------------------------------------------- | :------------------: | --------------------------------------------------------------- |
| **System Prompt Presets & Provider Templates** | `apps/reader/src/promptPresets.ts`, `AIView.tsx`           |        ✅ Yes        | Domain prompts & base URLs only — **zero API keys**             |
| **Precompiled WASM & `.fdict` Dictionaries**   | `apps/reader/public/*.wasm`, `public/dictionaries/*.fdict` |        ✅ Yes        | Offline scholarly dictionaries & 3.5 KB SIMD engine             |
| **Env Template**                               | `apps/reader/.env.local.example`                           |        ✅ Yes        | Safe empty placeholders for optional Dropbox/Sentry             |
| **Your AI API Keys & Provider Cards**          | Browser `localStorage`                                     |       ❌ Never       | Sent directly from your browser to your configured API endpoint |
| **Your Books, Highlights & Knowledge Bases**   | Browser `IndexedDB` / local `rags/*.db`                    |       ❌ Never       | Strictly gitignored (`rags/`, `*.db`, `*.sqlite`)               |
| **Personal Env Secrets (Dropbox / Sentry)**    | `apps/reader/.env.local`                                   |       ❌ Never       | Strictly gitignored (`.env*` except `*.example`)                |

### Automated Pre-Publish Guard

Before pushing your own fork or PR, run:

```bash
pnpm check:release
```

This scans every publishable file to guarantee **zero leaked API keys, tokens, personal filesystem paths, databases, or CRLF script regressions**, and verifies all binary `.wasm` / `.fdict` assets are intact.

---

## ⌨️ Keyboard Shortcuts

| Shortcut                   | Action                                                           |
| -------------------------- | ---------------------------------------------------------------- |
| `Ctrl + K` / `Cmd + K`     | Open Global Command Palette (books, actions, themes, dictionary) |
| `Alt + H`                  | Toggle between Home Library and Active Reading Session           |
| `Alt + Z`                  | Toggle Zen Focus Mode (`Esc` to exit)                            |
| `←` / `→`                  | Previous / Next page (ePub & Paged PDF)                          |
| `Ctrl + Wheel` / `+` / `-` | Smooth PDF zoom in / out                                         |
| `Ctrl + F`                 | Find in PDF / Book                                               |
| `G`                        | Open / Close PDF Visual Page Browser (Thumbnail Grid)            |

---

## 🛠 Development & Build Scripts

```bash
pnpm dev:reader                   # Start Reader dev server (http://localhost:7127)
pnpm build:reader                 # Build optimized production bundle (SWC minify)
pnpm start:reader                 # Run built production server on port 7127
pnpm lint:reader                  # Run ESLint & Next.js checks
pnpm check:release                # Run automated pre-release security & asset guard
pnpm --filter @flow/reader build:wasm   # Re-assemble WASM SIMD128 & scalar binaries
pnpm --filter @flow/reader build:fdict  # Repack .fdict binary dictionaries
```

### Monorepo Layout

```text
NoesisFlow/
├── apps/
│   ├── reader/           # Flagship Next.js ePub + PDF + WASM + AI Reader (port 7127)
│   │   ├── public/       # Precompiled .wasm engines, .fdict binaries, PDF CJK cmaps
│   │   ├── scripts/      # Zero-dep WASM assembler & .fdict binary packer
│   │   └── src/          # Components, BookChat, Hybrid RAG, WASM bindings, Presets
│   └── website/          # Marketing site (port 7117)
├── packages/
│   ├── epubjs/           # Enhanced vendored ePub.js engine
│   ├── internal/         # Shared utilities
│   └── tailwind/         # Shared Material-inspired Tailwind preset
├── scripts/
│   └── check-release.mjs # Automated secret & compatibility release guard
├── start.bat / start.sh  # Cross-platform 1-click setup & launch scripts
└── Dockerfile / docker-compose.yml
```

---

## 🙏 Acknowledgments & License

- Evolved from the open-source foundation of [pacexy/flow](https://github.com/pacexy/flow), reimagined as **NoesisFlow** with academic PDF tooling, Carta E-Ink mode, hand-assembled WebAssembly SIMD128 acceleration, custom `.fdict` binary scholarly dictionaries with context-aware domain disambiguation, flagship workspace UX, and a local-first Hybrid RAG + AI workbench.
- Powered by [Next.js](https://nextjs.org/), [PDF.js](https://mozilla.github.io/pdf.js/), [epub.js](https://github.com/futurepress/epub.js/), [sql.js](https://sql.js.org/), and [Dexie.js](https://dexie.org/).
- Licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)**.

<div align="center">
  <br />
  <strong>If NoesisFlow upgrades your research or reading workflow, please consider giving it a ⭐ Star!</strong>
</div>
