# Changelog

All notable changes to this project will be documented in this file.

## [1.0.1] - 2026-12-31

### Changed
- Switched license to **PolyForm Noncommercial License 1.0.0** (free for personal/noncommercial/research use; commercial licensing via author).
- Added universal MCP setup support for **OpenAI Codex** (`~/.codex/config.toml`), **Gemini CLI**, **VS Code**, **Zed**, and **Cline / Roo Code** alongside Antigravity, Kilo Code, OpenCode, Claude Code, Cursor, and Windsurf.
- Added visual showcase screenshots (`assets/*.png`) to `README.md` and `README.ar.md`.
- Added PayPal funding configuration (`.github/FUNDING.yml`) and portable release archive (`.tar.gz`).

## [1.0.0] - 2026-12-31

### Added
- Local-first **SQLite + FTS5** knowledge graph engine (`src/indexer/graph-db.ts`).
- Native **PHP 8** batch tokenizer (`scripts/php-tokenize.php` + `src/indexer/php-ast.ts`) with `namespace`/`use` PSR-4 hints, transitive `require_once` resolution, local receiver type inference, `T_CURLY_OPEN` block tracking, HTMX/AJAX/`fetch`/`<form action>` API detection, and inline `<script>` parsing via Acorn.
- **JavaScript** AST parser via `acorn` (`src/indexer/js-ast.ts`).
- **TypeScript** analyzer via Node `stripTypeScriptTypes()` + `acorn` + TS-only declaration extraction (`src/indexer/ts-ast.ts`).
- **Python** batch AST parser (`scripts/py-tokenize.py` + `src/indexer/py-ast.ts`) with FastAPI/Flask route decorators and typed parameter inference.
- Structural fallback parser (`src/indexer/parser.ts`) covering Go, Rust, Java, Kotlin, C#, C, C++, Ruby, Swift, Dart, SQL, GraphQL, Prisma, and Shell.
- Strict symbol-level cross-language edge isolation and `READ:SELECT` / `WRITE:*` SQL classification.
- Runtime dynamic call tracking (`dynamic_refs`).
- Structural hash duplicate detection (`cg_find_similar`) and Git fix history (`cg_recent_fixes`).
- Git diff impact analysis (`cg_detect_changes`) with read-only scoped syntax gate (`php -l`, `node --check`, `py_compile`).
- Architecture health reporting (`cg_health`): circular import detection (DFS), unreferenced symbols (excluding `*.min.js` / `*.bundle.js`), high-coupling files, and dynamic reference count.
- **12 MCP tools** over `stdio` (`src/server.ts`) and Antigravity lifecycle hooks (`hooks.json`, `scripts/hook-runner.mjs`).
- Standalone HTTP/SSE live viewer (`src/viewer/live-server.ts`, `src/cli.ts`) and embedded VS Code / Antigravity IDE extension (`vscode-extension/`).
- Real-time Canvas 2D topology UI (`ui/live-map.html`) with layered `Architecture`, `Focus` (activity trail + auto-follow camera), and `All Code` views, read-only SQL console, 3-tab inspector (`Properties`, `Relations`, `AI Chat`), and 14 localized interface languages.
- Automated universal MCP registration script (`scripts/setup-clients.mjs`) for Kilo Code, OpenCode, Claude Code, Cursor, and Windsurf.
- Integration test suite (`tests/run-tests.mjs`) and GitHub Actions CI/Release workflows.
