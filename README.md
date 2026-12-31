<div align="center">
  <img src="assets/logo.svg" alt="CodeGraph Sentinel" width="72" height="72" />
  <h1>CodeGraph Sentinel</h1>
  <p>Local-first static code knowledge graph, MCP tool server, lifecycle hook tracker, SQL query console, and real-time topology viewer.</p>
  <p>
    <a href="README.md"><strong>English</strong></a> |
    <a href="README.ar.md">العربية</a> |
    <a href="docs/ARCHITECTURE.md">Architecture</a> |
    <a href="docs/TOOLS.md">MCP Reference</a> |
    <a href="docs/SETUP.md">Integration Guide</a> |
    <a href="CONTRIBUTING.md">Contributing</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/license-MIT-0f172a.svg" alt="MIT" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-0f172a.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/storage-node%3Asqlite%20%2B%20FTS5-0f172a.svg" alt="SQLite FTS5" />
    <img src="https://img.shields.io/badge/transport-MCP%20stdio%20%7C%20HTTP%2FSSE-0f172a.svg" alt="MCP stdio and HTTP/SSE" />
  </p>
</div>

---

## Overview

CodeGraph Sentinel indexes a repository into a persistent **SQLite + FTS5** graph database stored at `.codegraph/graph.sqlite` and exposes deterministic structural queries over the **Model Context Protocol (MCP)**. It replaces blind lexical search (`grep`) with precomputed symbol graphs, caller/callee resolution, transitive import closures, API/database contract links, structural duplicate hashing, git history inspection, and scoped syntax verification.

All analysis runs locally with zero external network calls and zero native C++ build toolchains.

## Technical Capabilities

| Subsystem | Implementation | Output |
|---|---|---|
| **PHP 8 Analyzer** | Batch `token_get_all()` via `scripts/php-tokenize.php` + `src/indexer/php-ast.ts` | Classes, interfaces, traits, enums, functions, methods, `namespace`/`use` PSR-4 hints, `require_once` resolution, `$var = new T()` / `$this->prop = new T()` local type inference, `T_CURLY_OPEN` block boundaries, HTMX (`hx-*`), AJAX, `fetch`, and `<form action>` endpoints, inline `<script>` delegated to Acorn |
| **JavaScript Analyzer** | `acorn` AST (`src/indexer/js-ast.ts`) | ES modules/CommonJS imports, classes, methods, functions, arrow bindings, Express/Fastify routes, `fetch`/`axios` calls, local `new T()` ownership |
| **TypeScript Analyzer** | Node `stripTypeScriptTypes()` + `acorn` + declaration scan (`src/indexer/ts-ast.ts`) | `.ts`/`.mts`/`.cts` AST plus `interface`, `type`, and `enum` declarations (`.tsx`/`.jsx` fall back to structural parser) |
| **Python Analyzer** | Batch `ast.parse()` via `scripts/py-tokenize.py` + `src/indexer/py-ast.ts` | Classes, inheritance, functions/methods, FastAPI/Flask route decorators, typed parameter and assignment inference |
| **Additional Languages** | Structural parser (`src/indexer/parser.ts`) | Go, Rust, Java, Kotlin, C#, C, C++, Ruby, Swift, Dart, SQL, GraphQL, Prisma, Shell |
| **Cross-Layer Resolution** | `CodeGraphDB.resolveEdges()` (`src/indexer/graph-db.ts`) | Strict symbol-level language isolation, exact owner matching, 2-hop transitive import closure, noise-file deprioritization (`install*.php`, `setup.php`, `migrate.php`, `seed.php`, `licensing/login.php`), relative API path resolution, `READ:SELECT` / `WRITE:*` SQL classification |
| **Runtime Blind-Spot Tracking** | `dynamic_refs` table | Flags `call_user_func`, `$fn()`, `eval`, `window[action]()`, and dynamic `getattr` calls so consumers know where static resolution stops |
| **Duplicate Detection** | Normalized token SHA-256 (`structural_hash`) + FTS5 overlap | Identifies structurally equivalent functions/methods across files regardless of variable naming |
| **Verification Gate** | `src/indexer/syntax-gate.ts` | Read-only syntax checks scoped strictly to modified Git files (`php -l`, `node --check`, `py_compile`) |
| **Architecture Health** | `CodeGraphDB.getArchitectureHealth()` | DFS circular import detection, unreferenced symbol list (excluding `*.min.js` / `*.bundle.js`), high-coupling files, and dynamic reference counts |
| **Live Visualization** | HTTP/SSE server (`src/viewer/live-server.ts`) + Canvas 2D (`ui/live-map.html`) | Layered architecture layout, `Focus` mode with numbered activity trail and auto-follow camera, read-only SQL console, 3-tab inspector (`Properties`, `Relations`, `AI Chat`), and IDE webview host |
| **Localization** | Embedded dictionary (`ui/live-map.html`) | 14 interface locales with automatic LTR/RTL layout switching (default: `en`) |

## Prerequisites

- **Node.js `>= 22`** (required for built-in `node:sqlite` with `FTS5` and `node:module` `stripTypeScriptTypes`)
- Optional runtimes (enable native AST/tokenizer pipelines and scoped syntax checks):
  - **PHP `>= 8.0`** on `PATH`
  - **Python `>= 3.10`** on `PATH`
  - **Git** on `PATH` (required for `cg_recent_fixes` and `cg_detect_changes`)

## Installation and Build

```bash
git clone https://github.com/whatisup223/codegraph-sentinel.git
cd codegraph-sentinel
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

Build outputs:
- `dist/` — compiled TypeScript output used by local development and `vscode-extension/`
- `dist-plugin/` — self-contained plugin bundle (single-file ESM server, CLI viewer, hook runner, PHP/Python tokenizers, skill, UI, and manifest; zero `node_modules` required at runtime)

## Editor and Agent Integration

### Automated MCP Registration

Registers `dist-plugin/dist/server.js` into detected client configs after creating a `.cg-backup` copy of each modified file:

```bash
npm run setup
```

Pass `--all` to create config directories for clients that are not yet present:

```bash
node scripts/setup-clients.mjs --all
```

| Client | Target Config | Schema Key |
|---|---|---|
| Kilo Code | `~/.config/kilo/kilo.jsonc` | `mcp.codegraph` |
| OpenCode | `~/.config/opencode/opencode.json` | `mcp.codegraph` |
| Claude Code | `~/.claude.json` | `mcpServers.codegraph` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.codegraph` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.codegraph` |

### Google Antigravity Plugin

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

Full per-editor setup and embedded IDE extension instructions are documented in [docs/SETUP.md](docs/SETUP.md).

### Standalone Live Viewer

```bash
node dist-plugin/dist/cli.js /path/to/repository [--port 4177] [--no-open]
```

Serves the web UI on `http://127.0.0.1:4177` and streams file-watcher (`fs.watch`) and SQLite WAL change events over Server-Sent Events (`/api/events`).

## Command Reference

| Script | Command | Purpose |
|---|---|---|
| `npm run typecheck` | `tsc --noEmit` | Strict TypeScript type checking |
| `npm run build` | `tsc` | Compile `src/` to `dist/` |
| `npm run bundle` | `node scripts/bundle-plugin.mjs` | Build self-contained `dist-plugin/` bundle |
| `npm test` | `node tests/run-tests.mjs` | Run integration assertions (PHP, JS-in-PHP, TS, Python, SQL READ/WRITE, cycle detection, syntax gate) |
| `npm run setup` | `node scripts/setup-clients.mjs` | Register MCP server across supported clients |

## MCP Tool Surface

See [docs/TOOLS.md](docs/TOOLS.md) for full parameter schemas and return structures.

| Tool | Role |
|---|---|
| `cg_index` | Incremental or forced workspace indexing |
| `cg_prepare_task` | Token-efficient context card (targets, impact, duplicates, recent fixes) |
| `cg_trace_symbol` | Symbol signature, line span, callers, and callees |
| `cg_impact_radius` | Breadth-first upstream blast radius with `exact` / `inferred` confidence |
| `cg_find_similar` | Structural hash and keyword overlap duplicate lookup |
| `cg_recent_fixes` | Git commit history lookup (`git log -S`) for prior fixes |
| `cg_get_slice` | Bounded line-range source reader |
| `cg_checklist` | Session state tracking (`editing`, `inspecting`, `impacted`, `duplicate`, `verified`) |
| `cg_detect_changes` | `git status --porcelain` mapped to impacted symbols + syntax gate |
| `cg_health` | Circular imports, unreferenced symbols, hot files, dynamic ref count |
| `cg_live_map` | Opens the live viewer and returns an initial graph snapshot |
| `cg_live_delta` | App-only polling endpoint (`visibility: ["app"]`, zero LLM token overhead) |

## Accuracy Boundaries

Static analysis cannot observe values assembled purely at runtime. Dynamic invocations (`$fn()`, `call_user_func`, `window[action]()`, concatenated SQL strings) are recorded in `dynamic_refs` and surfaced in the inspector rather than silently dropped. In `src/indexer/parser.ts`, languages without a dedicated AST pipeline (Go, Rust, Java, Kotlin, C#, C/C++, Ruby, Swift, Dart, and `.tsx`/`.jsx`) rely on structural pattern parsing and do not yet resolve local receiver types.

## Author and License

- **Author:** Muhammed al dessouki
- **GitHub:** https://github.com/whatisup223
- **WhatsApp:** +201022035190
- **License:** MIT — see [LICENSE](LICENSE)
