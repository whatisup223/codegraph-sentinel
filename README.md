<div align="center">
  <img src="assets/logo.svg" alt="CodeGraph Sentinel" width="72" height="72" />
  <h1>CodeGraph Sentinel</h1>
  <p>Local-first static code knowledge graph, MCP tool server, lifecycle hook tracker, SQL query console, built-in AI explainer, and real-time topology viewer.</p>
  <p>
    <a href="README.md"><strong>English</strong></a> |
    <a href="README.ar.md">العربية</a> |
    <a href="docs/ARCHITECTURE.md">Architecture</a> |
    <a href="docs/TOOLS.md">MCP Reference</a> |
    <a href="docs/SETUP.md">Integration Guide</a> |
    <a href="CHANGELOG.md">Changelog</a> |
    <a href="SECURITY.md">Security</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-b91c1c.svg" alt="PolyForm Noncommercial 1.0.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-0f172a.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/storage-node%3Asqlite%20%2B%20FTS5-0f172a.svg" alt="SQLite FTS5" />
    <img src="https://img.shields.io/badge/transport-MCP%20stdio%20%7C%20HTTP%2FSSE-0f172a.svg" alt="MCP stdio and HTTP/SSE" />
    <a href="https://paypal.me/MohamedE235?locale.x=en_US&country.x=EG"><img src="https://img.shields.io/badge/PayPal-Support-00457C?logo=paypal&logoColor=white" alt="PayPal Support" /></a>
  </p>
</div>

---

## Overview

CodeGraph Sentinel indexes a repository into a persistent **SQLite + FTS5** graph database stored at `.codegraph/graph.sqlite` and exposes deterministic structural queries over the **Model Context Protocol (MCP)**. It replaces blind lexical search (`grep`) with precomputed symbol graphs, caller/callee resolution, transitive import closures, API/database contract links, structural duplicate hashing, git history inspection, and scoped syntax verification.

All analysis runs locally with zero external network calls and zero native C++ build toolchains.

## Visual Tour

| Architecture Overview (`Architecture` mode) | Full Symbol Graph (`All Code` mode) |
|---|---|
| ![Architecture Map](assets/architecture-map.png) | ![All Code Graph](assets/all-code-graph.png) |

| Git Diff Impact & Live Trail | Inspector Properties & Actions |
|---|---|
| ![Git Changes Impact](assets/git-changes-impact.png) | ![Inspector Properties](assets/inspector-properties.png) |

| Inspector Relations (`Callers` / `Impact Radius`) | Built-in AI Chat (Markdown & Skeleton Loader) |
|---|---|
| ![Inspector Relations](assets/inspector-relations.png) | ![AI Chat Explain](assets/ai-chat-explain.png) |

| Read-Only SQL Query Console | Symbol Explorer |
|---|---|
| ![Query Console](assets/query-console.png) | ![Symbol Explorer](assets/symbol-explorer.png) |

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

Pre-built release artifacts (`.zip`, `.vsix`, `.tar.gz`) are available on **[GitHub Releases](https://github.com/whatisup223/codegraph-sentinel/releases)**. To build from source:

```bash
git clone https://github.com/whatisup223/codegraph-sentinel.git
cd codegraph-sentinel
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

## Editor and Agent Integration

Register the bundled MCP server across detected editors/agents in one command (creates a `.cg-backup` before modifying any file):

```bash
npm run setup
```

Pass `--all` to also initialize configs for editors not yet installed: `node scripts/setup-clients.mjs --all`.

| Client | Target Config | Format / Key |
|---|---|---|
| **Google Antigravity** | `agy plugin install ./dist-plugin` | Native plugin + embedded IDE `.vsix` |
| **OpenAI Codex** | `~/.codex/config.toml` | TOML `[mcp_servers.codegraph]` |
| **Kilo Code** | `~/.config/kilo/kilo.jsonc` | `mcp.codegraph` |
| **OpenCode** | `~/.config/opencode/opencode.json` | `mcp.codegraph` |
| **Claude Code** | `~/.claude.json` | `mcpServers.codegraph` |
| **Gemini CLI** | `~/.gemini/settings.json` | `mcpServers.codegraph` |
| **Cursor** | `~/.cursor/mcp.json` | `mcpServers.codegraph` + `.vsix` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.codegraph` + `.vsix` |
| **VS Code** | `User/mcp.json` | `servers.codegraph` + `.vsix` |
| **Zed** | `Zed/settings.json` | `context_servers.codegraph` |
| **Cline / Roo Code** | `cline_mcp_settings.json` | `mcpServers.codegraph` |

Full per-editor setup and HTTP API reference: [docs/SETUP.md](docs/SETUP.md).

## MCP Tool Surface

Full schemas: [docs/TOOLS.md](docs/TOOLS.md).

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

## License & Commercial Use

Licensed under the **PolyForm Noncommercial License 1.0.0** ([LICENSE](LICENSE)).

- **Free** for personal projects, learning, academic/research use, and noncommercial open-source work.
- **Commercial use is not permitted** without a separate commercial license from the author.

## Support & Author

- **Author:** Muhammed al dessouki
- **GitHub:** https://github.com/whatisup223
- **WhatsApp (Commercial Licensing / Inquiries):** +201022035190
- **Sponsor / Support:** [PayPal](https://paypal.me/MohamedE235?locale.x=en_US&country.x=EG)
