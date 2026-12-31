# Integration & Setup Guide

## 1. Release Downloads vs. Building from Source

Pre-built release artifacts are published on [GitHub Releases](https://github.com/whatisup223/codegraph-sentinel/releases):
- `codegraph-sentinel-plugin-v*.zip` — self-contained Antigravity plugin & standalone MCP server (`dist-plugin/`)
- `codegraph-sentinel-vscode-v*.vsix` — IDE extension for Antigravity IDE, VS Code, Cursor, and Windsurf
- `codegraph-sentinel-portable-v*.tar.gz` — portable bundle with `scripts/setup-clients.mjs`

Or build directly from source:

```bash
npm install
npm run typecheck
npm run build     # emits dist/
npm run bundle    # emits dist-plugin/ (zero runtime node_modules)
npm test          # runs end-to-end assertions
```

## 2. Automated MCP Registration (One Command)

Registers `dist-plugin/dist/server.js` across detected clients and writes a `.cg-backup` before modifying any existing file:

```bash
npm run setup
```

Pass `--all` to also initialize config files for clients not currently present on disk:

```bash
node scripts/setup-clients.mjs --all
```

## 3. Per-Client Configuration

Replace `<REPO_ROOT>` with the absolute path to your `codegraph-sentinel` directory.

### Google Antigravity (Plugin / App / CLI / IDE)

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

Bundled components in `dist-plugin/`: `plugin.json`, `mcp_config.json`, `hooks.json`, `scripts/hook-runner.mjs`, `skills/codegraph-workflow/SKILL.md`, `ui/live-map.html`.

### Antigravity IDE / VS Code / Cursor / Windsurf (Embedded Sidebar Extension)

Install `codegraph-sentinel-vscode-v*.vsix` via **Extensions → Install from VSIX...** (or `code --install-extension ...`), or copy `vscode-extension/` to:
- Antigravity IDE: `~/.antigravity-ide/extensions/codegraph-sentinel.codegraph-sentinel-1.0.0`
- VS Code: `~/.vscode/extensions/codegraph-sentinel.codegraph-sentinel-1.0.0`

Then run `Developer: Reload Window`. Optionally set `codegraphSentinel.corePath` if the repository lives in a custom path.

### OpenAI Codex (CLI / IDE Extension / ChatGPT Desktop)

Config path: `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`):

```toml
[mcp_servers.codegraph]
command = "node"
args = ["<REPO_ROOT>/dist-plugin/dist/server.js"]
startup_timeout_sec = 30
tool_timeout_sec = 120
```

Or via CLI:

```bash
codex mcp add codegraph -- node <REPO_ROOT>/dist-plugin/dist/server.js
```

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

### Claude Code, Gemini CLI, Cursor, Windsurf, Cline / Roo Code

- Claude Code: `~/.claude.json` (or `claude mcp add codegraph -- node <REPO_ROOT>/dist-plugin/dist/server.js`)
- Gemini CLI: `~/.gemini/settings.json`
- Cursor: `~/.cursor/mcp.json`
- Windsurf: `~/.codeium/windsurf/mcp_config.json`
- Cline / Roo Code: `cline_mcp_settings.json`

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

### VS Code Native MCP (`User/mcp.json`)

```json
{
  "servers": {
    "codegraph": {
      "type": "stdio",
      "command": "node",
      "args": ["<REPO_ROOT>/dist-plugin/dist/server.js"]
    }
  }
}
```

### Zed Editor (`settings.json`)

```json
{
  "context_servers": {
    "codegraph": {
      "command": {
        "path": "node",
        "args": ["<REPO_ROOT>/dist-plugin/dist/server.js"]
      }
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
node dist-plugin/dist/cli.js /path/to/repository [--port 4177] [--no-open]
```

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
