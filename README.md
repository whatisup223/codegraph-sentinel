<div align="center">
  <img src="assets/logo.svg" alt="CodeGraph Sentinel Logo" width="84" height="84" />
  <h1>CodeGraph Sentinel</h1>
  <p><strong>Local-first code knowledge graph, duplicate &amp; regression guard, token-saving context slicer, SQL query console, built-in AI chat, and real-time interactive map for AI coding agents.</strong></p>

  <p>
    <a href="README.md"><strong>English</strong></a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="docs/SETUP.md">Setup Guide</a> ·
    <a href="docs/ARCHITECTURE.md">Architecture</a> ·
    <a href="docs/TOOLS.md">MCP Tools</a> ·
    <a href="CONTRIBUTING.md">Contributing</a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-green.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/MCP-ready-38bdf8.svg" alt="MCP Ready" />
    <img src="https://img.shields.io/badge/UI%20languages-14-f59e0b.svg" alt="14 UI Languages" />
  </p>
</div>

---

## Why CodeGraph Sentinel?

Coding agents lose accuracy when they rely on blind `grep` across large repositories—forgetting callers, duplicating helpers, or reverting prior fixes. **CodeGraph Sentinel** gives every agent a persistent, local-first structural index in **SQLite + FTS5** (zero external servers, zero cloud leakage, zero native C++ build dependencies on Windows/macOS/Linux).

### Highlights

- **Real AST & Tokenizer Pipelines**
  - **PHP 8** — native Zend `token_get_all()` batch tokenizer with `namespace`/`use` PSR-4 resolution, 2-hop transitive `require_once` closure, `$var = new Class()` and `$this->prop = new Class()` local type inference, `T_CURLY_OPEN` block tracking, HTMX / AJAX / `fetch` / `<form action>` API mapping, and inline `<script>` parsing via Acorn.
  - **JavaScript / Node.js** — full `acorn` AST parser.
  - **TypeScript** — Node `stripTypeScriptTypes()` + `acorn` AST + TS-only `interface` / `type` / `enum` extraction.
  - **Python** — native `ast` batch parser with class/method/decorator route extraction and typed-parameter call binding.
  - **14 additional formats** — structural parser for Go, Rust, Java, Kotlin, C#, C, C++, Ruby, Swift, Dart, SQL, GraphQL, Prisma, and Shell.
- **Database `READ` / `WRITE` & Dynamic Reference Awareness**
  - Classifies SQL and ORM calls into `READ:SELECT` vs `WRITE:INSERT / UPDATE / DELETE` per table.
  - Flags dynamic runtime calls (`call_user_func`, `$fn()`, `eval`, `window[action]()`, dynamic `getattr`) so agents know where static analysis stops.
- **Token-Saving Progressive Disclosure**
  - Compact task cards (`cg_prepare_task`) and exact symbol slicing (`cg_get_slice`) avoid dumping entire files into context.
- **Real-Time Live Map (IDE Extension + Standalone Viewer)**
  - **Architecture**, **Focus**, and **All Code** views with layered clustering and automatic `Fit`.
  - **Focus Mode Live Trail** (`A → B → C`), clickable **Live Timeline**, and smooth **Auto-Follow** camera (`Follow` toggle).
  - **3-tab Inspector:** `Properties` (toggleable `Trace`, `Impact`, `E2E Flow`, `Similar`, `Git Fixes`, `Code Slice`, `Verify` + SQL templates), `Relations` (with table `READ`/`WRITE` & dynamic refs), and `AI Chat` (auto RTL/LTR Markdown, skeleton loader, editor model or OpenAI-compatible providers + live `/models` discovery + SQLite caching).
- **14 UI Languages with crisp inline SVG flags**
  - English (default), العربية (Egypt SVG flag, full RTL), Français, Español, Deutsch, Italiano, Türkçe, Русский, Português, हिन्दी, Bahasa Indonesia, 中文, 日本語, 한국어.
- **Multi-Agent Support**
  - Works with **Google Antigravity** (App / IDE / CLI), **Kilo Code**, **OpenCode**, **Claude Code**, **Cursor**, and **Windsurf**.

---

## Quick Start

### Requirements

- **Node.js 22+** (uses built-in `node:sqlite` + `FTS5`)
- Optional for best AST accuracy:
  - **PHP 8+** CLI (`php`) for native PHP tokenization and `php -l` syntax gate
  - **Python 3.10+** CLI (`python`) for native Python `ast` parsing and `py_compile` gate

### Install, Build & Verify

```bash
git clone https://github.com/whatisup223/codegraph-sentinel.git
cd codegraph-sentinel
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

### One-Command Universal MCP Setup

Register the bundled MCP server across detected editors/agents (automatic `.cg-backup` created before modifying any config):

```bash
npm run setup
```

For Google Antigravity plugin installation:

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

For detailed per-editor instructions (Kilo Code, OpenCode, Claude Code, Cursor, Windsurf, and the embedded Antigravity IDE extension), see **[docs/SETUP.md](docs/SETUP.md)**.

### Standalone Live Viewer

Run the universal real-time viewer alongside any editor or agent:

```bash
node dist-plugin/dist/cli.js /path/to/your/project
```

On Windows, you can also drag a project folder onto `open-live-map.bat`.

---

## MCP Tools (12)

Full reference with parameters and examples: **[docs/TOOLS.md](docs/TOOLS.md)**.

| Tool | Purpose |
|---|---|
| `cg_index` | Incrementally index or refresh the workspace graph |
| `cg_prepare_task` | Build a compact context card before editing |
| `cg_trace_symbol` | Inspect a symbol's signature, callers, callees, and line range |
| `cg_impact_radius` | Calculate blast radius grouped by hop depth and confidence |
| `cg_find_similar` | Detect existing functions/helpers with matching structural hash |
| `cg_recent_fixes` | Query Git commit history for prior fixes touching a file/symbol |
| `cg_get_slice` | Read only the exact line slice of a symbol (saves context tokens) |
| `cg_checklist` | Track editing, inspecting, impacted-pending, and verified symbols |
| `cg_detect_changes` | Map `git status` to impacted symbols + scoped syntax checks |
| `cg_health` | Report circular imports, unreferenced symbols, hot files, and dynamic refs |
| `cg_live_map` | Open the real-time interactive visual map |
| `cg_live_delta` | *(App-only, zero LLM tokens)* Streams live graph updates to the UI |

---

## Honest Scope & Limitations

No static analyzer can guarantee 100% recall on dynamic languages (`PHP`, `JavaScript`, `Python`). Runtime-constructed calls (`$fn()`, `call_user_func`, `window[action]`, dynamically concatenated SQL) are explicitly flagged in `dynamic_refs` instead of silently ignored.

- For **PHP + JS/TS + MySQL** repositories, CodeGraph Sentinel provides strong end-to-end mapping (page/form/fetch → API endpoint → service → DB `READ`/`WRITE`).
- For **Go, Rust, Java, C#, C/C++, Ruby, Swift, Dart**, it currently uses a fast structural parser (`src/indexer/parser.ts`). Community PRs for `web-tree-sitter` WASM grammars are welcome.

---

## Developer & Credits

- **Developer:** Muhammed al dessouki
- **GitHub:** [github.com/whatisup223](https://github.com/whatisup223)
- **WhatsApp:** [+201022035190](https://wa.me/201022035190)
- **Origin:** Made with love in Egypt

## License

MIT — see [LICENSE](LICENSE).
