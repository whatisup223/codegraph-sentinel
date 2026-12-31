# Setup Guide

CodeGraph Sentinel runs locally over MCP (`stdio`) and ships both an **Antigravity Plugin** bundle (`dist-plugin/`) and a **VS Code / Antigravity IDE extension** (`vscode-extension/`).

## 1. Build the Bundle

```bash
npm install
npm run build
npm run bundle
npm test
```

## 2. Automatic Setup (Recommended)

```bash
npm run setup
```

This registers the MCP server automatically (backing up existing configs to `*.cg-backup`) in:
- **Kilo Code** — `~/.config/kilo/kilo.jsonc`
- **OpenCode** — `~/.config/opencode/opencode.json`
- **Claude Code** — `~/.claude.json`
- **Cursor** — `~/.cursor/mcp.json` (pass `--all` to create missing config directories)
- **Windsurf** — `~/.codeium/windsurf/mcp_config.json` (pass `--all` to create missing config directories)

## 3. Manual Per-Editor Configuration

Replace `<PATH_TO_REPO>` with the full path to your cloned `codegraph-sentinel` directory.

### Google Antigravity (App / CLI / IDE)

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

### Antigravity IDE / VS Code Embedded Sidebar Extension

Copy `vscode-extension/` into your extensions directory:
- **Antigravity IDE:** `~/.antigravity-ide/extensions/codegraph-sentinel.codegraph-sentinel-1.0.0`
- **VS Code:** `~/.vscode/extensions/codegraph-sentinel.codegraph-sentinel-1.0.0`

Then run `Developer: Reload Window`. Optionally set `codegraphSentinel.corePath` in settings if the repository lives in a custom path.

### Kilo Code (`~/.config/kilo/kilo.jsonc`) & OpenCode (`~/.config/opencode/opencode.json`)

```json
{
  "mcp": {
    "codegraph": {
      "type": "local",
      "command": ["node", "<PATH_TO_REPO>/dist-plugin/dist/server.js"],
      "enabled": true
    }
  }
}
```

### Claude Code (`~/.claude.json`), Cursor (`~/.cursor/mcp.json`), Windsurf (`~/.codeium/windsurf/mcp_config.json`)

```json
{
  "mcpServers": {
    "codegraph": {
      "command": "node",
      "args": ["<PATH_TO_REPO>/dist-plugin/dist/server.js"]
    }
  }
}
```

## 4. Built-in AI Chat Configuration

Open **Settings → AI Provider** inside the CodeGraph Sentinel UI:
- **Editor Model (Native)** — queries `vscode.lm.selectChatModels()` when supported by the host editor (no API key needed).
- **Ollama (Local Free)** — `http://localhost:11434/v1` (e.g., `qwen2.5-coder:7b`).
- **Google Gemini / OpenRouter / OpenAI / Custom** — any OpenAI-compatible `/chat/completions` endpoint. Live models are fetched automatically via `/models`.

## 5. Standalone Viewer

```bash
node dist-plugin/dist/cli.js /path/to/your/project
```

Opens at `http://127.0.0.1:4177` and watches both file changes and SQLite MCP/hook events in real time via SSE.
