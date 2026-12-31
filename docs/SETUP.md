# Integration & Setup Guide

## 1. Build Artifacts

CodeGraph Sentinel produces two build targets:

```bash
npm install
npm run typecheck
npm run build     # emits dist/ (used by local dev and vscode-extension/)
npm run bundle    # emits dist-plugin/ (self-contained runtime bundle)
npm test          # runs end-to-end integration assertions
```

## 2. Automated MCP Registration

Run the setup script to register `dist-plugin/dist/server.js` into all detected MCP clients. Existing files are backed up to `<file>.cg-backup` before modification.

```bash
npm run setup
```

To also initialize config directories for clients not currently detected on disk:

```bash
node scripts/setup-clients.mjs --all
```

## 3. Manual Configuration by Client

Replace `<REPO_ROOT>` with the absolute path to the repository.

### Google Antigravity (Plugin)

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

Components bundled inside `dist-plugin/`:
- `plugin.json` — manifest
- `mcp_config.json` — local stdio MCP server (`cg`)
- `hooks.json` + `scripts/hook-runner.mjs` — `PreToolUse`, `PostToolUse`, `Stop` handlers
- `skills/codegraph-workflow/SKILL.md` — structured agent protocol
- `ui/live-map.html` — MCP App HTML resource

### Antigravity IDE / VS Code (Embedded Extension)

Copy `vscode-extension/` to:
- Antigravity IDE: `~/.antigravity-ide/extensions/codegraph-sentinel.codegraph-sentinel-1.0.0`
- VS Code: `~/.vscode/extensions/codegraph-sentinel.codegraph-sentinel-1.0.0`

Execute `Developer: Reload Window`. The extension locates the compiled engine automatically across `codegraphSentinel.corePath`, `<ext>/core`, `~/.gemini/config/plugins/codegraph-sentinel`, `~/Desktop/codegraph-sentinel`, and `~/codegraph-sentinel`.

### Kilo Code & OpenCode

- Kilo Code: `~/.config/kilo/kilo.jsonc`
- OpenCode: `~/.config/opencode/opencode.json`

```json
{
  "mcp": {
    "codegraph": {
      "type": "local",
      "command": ["node", "<REPO_ROOT>/dist-plugin/dist/server.js"],
      "enabled": true
    }
  }
}
```

### Claude Code, Cursor, Windsurf

- Claude Code: `~/.claude.json`
- Cursor: `~/.cursor/mcp.json`
- Windsurf: `~/.codeium/windsurf/mcp_config.json`

```json
{
  "mcpServers": {
    "codegraph": {
      "command": "node",
      "args": ["<REPO_ROOT>/dist-plugin/dist/server.js"]
    }
  }
}
```

## 4. Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `CODEGRAPH_WORKSPACE` | `process.cwd()` | Default workspace root for the MCP server and hooks |
| `CODEGRAPH_DATA_DIR` | `<workspace>/.codegraph` | Optional override for SQLite storage directory |

## 5. Standalone HTTP/SSE Viewer

```bash
node dist-plugin/dist/cli.js /path/to/repository --port 4177
```

Flags:
- `--port <number>` — starting port (increments up to `+15` if already in use; default `4177`)
- `--no-open` — do not launch the system browser automatically

### HTTP API Endpoints

| Method & Path | Purpose |
|---|---|
| `GET /api/health` | Liveness status, active workspace path, bound port |
| `GET /api/snapshot?mode=architecture\|focus\|full&maxNodes=N&kind=K` | Graph nodes, edges, kind counts, stats, and recent events |
| `GET /api/events` | Server-Sent Events stream triggered by `fs.watch` and SQLite WAL updates |
| `GET /api/trace?id=<symbolId>` | Neighbors, impact radius, table `READ`/`WRITE`, and `dynamic_refs` |
| `GET /api/flow?id=<symbolId>` | 3-hop upstream/downstream flow traversal |
| `GET /api/detect-changes` | `git status --porcelain` symbols, upstream impact, and scoped syntax checks |
| `GET /api/health-report` | Circular dependencies, unreferenced symbols, hot files, dynamic reference count |
| `POST /api/action` | `{ action: "reindex" \| "reset" \| "inspect_file" \| "switch_workspace" }` |
| `POST /api/run-action` | `{ op: "trace" \| "impact" \| "similar" \| "fixes" \| "slice" \| "verify", symbol }` |
| `POST /api/query` | Read-only SQL console (`SELECT`, `WITH`, `PRAGMA`, `EXPLAIN` only) |
| `POST /api/explain` | Cached explanation lookup and compact prompt builder |
| `POST /api/ai-chat` | Direct OpenAI-compatible `/chat/completions` proxy |
| `POST /api/models` | Live model discovery via `<baseUrl>/models` |
| `GET` / `POST /api/settings` | Persistent UI and provider settings (`<dbDir>/settings.json`) |
