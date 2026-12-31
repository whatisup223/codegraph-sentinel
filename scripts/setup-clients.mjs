import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const serverEntry = path.join(root, "dist-plugin", "dist", "server.js").replace(/\\/g, "/");
const home = os.homedir();
const createMissing = process.argv.includes("--all");

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const bak = `${filePath}.cg-backup`;
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(filePath, bak);
  }
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return {};
  const stripped = raw.replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(stripped);
}

function writeJsonSafe(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  backupFile(filePath);
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function registerOpenCodeStyle(label, filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir) && !createMissing) {
    console.log(`[skip] ${label} (not installed: ${dir})`);
    return;
  }
  const cfg = readJsonSafe(filePath);
  if (!cfg.mcp || typeof cfg.mcp !== "object") cfg.mcp = {};
  cfg.mcp.codegraph = {
    type: "local",
    command: ["node", serverEntry],
    enabled: true,
  };
  writeJsonSafe(filePath, cfg);
  console.log(`[ok]   ${label} -> ${filePath}`);
}

function registerStandardMcpStyle(label, filePath, serverKey = "codegraph") {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir) && !createMissing) {
    console.log(`[skip] ${label} (not installed: ${dir})`);
    return;
  }
  const cfg = readJsonSafe(filePath);
  if (!cfg.mcpServers || typeof cfg.mcpServers !== "object") cfg.mcpServers = {};
  cfg.mcpServers[serverKey] = {
    command: "node",
    args: [serverEntry],
  };
  writeJsonSafe(filePath, cfg);
  console.log(`[ok]   ${label} -> ${filePath}`);
}

function registerCodexToml(label, filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir) && !createMissing) {
    console.log(`[skip] ${label} (not installed: ${dir})`);
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  backupFile(filePath);
  let content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  const block = [
    `[mcp_servers.codegraph]`,
    `command = "node"`,
    `args = ["${serverEntry}"]`,
    `startup_timeout_sec = 30`,
    `tool_timeout_sec = 120`,
  ].join("\n");

  const sectionRe = /\[mcp_servers\.codegraph\][\s\S]*?(?=\n\[|$)/m;
  if (sectionRe.test(content)) {
    content = content.replace(sectionRe, block);
  } else {
    content = content.trimEnd() ? `${content.trimEnd()}\n\n${block}\n` : `${block}\n`;
  }
  fs.writeFileSync(filePath, content, "utf8");
  console.log(`[ok]   ${label} -> ${filePath}`);
}

function registerZedStyle(label, filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir) && !createMissing) {
    console.log(`[skip] ${label} (not installed: ${dir})`);
    return;
  }
  const cfg = readJsonSafe(filePath);
  if (!cfg.context_servers || typeof cfg.context_servers !== "object") cfg.context_servers = {};
  cfg.context_servers.codegraph = {
    command: {
      path: "node",
      args: [serverEntry],
    },
  };
  writeJsonSafe(filePath, cfg);
  console.log(`[ok]   ${label} -> ${filePath}`);
}

function registerVsCodeMcp(label, filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir) && !createMissing) {
    console.log(`[skip] ${label} (not installed: ${dir})`);
    return;
  }
  const cfg = readJsonSafe(filePath);
  if (!cfg.servers || typeof cfg.servers !== "object") cfg.servers = {};
  cfg.servers.codegraph = {
    type: "stdio",
    command: "node",
    args: [serverEntry],
  };
  writeJsonSafe(filePath, cfg);
  console.log(`[ok]   ${label} -> ${filePath}`);
}

if (!fs.existsSync(serverEntry)) {
  console.error(`Error: Bundled server not found at ${serverEntry}. Run "npm run bundle" first.`);
  process.exit(1);
}

const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, ".config");

console.log(`CodeGraph Sentinel — Universal MCP Setup`);
console.log(`Server: ${serverEntry}\n`);

// 1. Kilo Code (~/.config/kilo/kilo.jsonc)
registerOpenCodeStyle("Kilo Code", path.join(home, ".config", "kilo", "kilo.jsonc"));

// 2. OpenCode (~/.config/opencode/opencode.json)
registerOpenCodeStyle("OpenCode", path.join(home, ".config", "opencode", "opencode.json"));

// 3. Claude Code (~/.claude.json)
registerStandardMcpStyle("Claude Code", path.join(home, ".claude.json"));

// 4. OpenAI Codex CLI / IDE (~/.codex/config.toml)
registerCodexToml("OpenAI Codex", path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "config.toml"));

// 5. Gemini CLI (~/.gemini/settings.json)
registerStandardMcpStyle("Gemini CLI", path.join(home, ".gemini", "settings.json"));

// 6. Cursor (~/.cursor/mcp.json)
registerStandardMcpStyle("Cursor", path.join(home, ".cursor", "mcp.json"));

// 7. Windsurf (~/.codeium/windsurf/mcp_config.json)
registerStandardMcpStyle("Windsurf", path.join(home, ".codeium", "windsurf", "mcp_config.json"));

// 8. VS Code native MCP (mcp.json)
const vscodeDir = process.platform === "win32"
  ? path.join(appData, "Code", "User", "mcp.json")
  : process.platform === "darwin"
  ? path.join(home, "Library", "Application Support", "Code", "User", "mcp.json")
  : path.join(xdgConfig, "Code", "User", "mcp.json");
registerVsCodeMcp("VS Code", vscodeDir);

// 9. Zed Editor (settings.json)
const zedDir = process.platform === "win32"
  ? path.join(appData, "Zed", "settings.json")
  : path.join(xdgConfig, "zed", "settings.json");
registerZedStyle("Zed", zedDir);

// 10. Cline / Roo Code globalStorage (if present under Antigravity IDE or VS Code)
for (const base of [path.join(appData, "Antigravity IDE", "User", "globalStorage"), path.join(appData, "Code", "User", "globalStorage")]) {
  for (const extId of ["saoudrizwan.claude-dev", "rooveterinaryinc.roo-cline"]) {
    const p = path.join(base, extId, "settings", "cline_mcp_settings.json");
    if (fs.existsSync(path.dirname(p))) {
      registerStandardMcpStyle(`Cline/Roo (${extId})`, p);
    }
  }
}

console.log(`\n[info] Google Antigravity plugin: run "agy plugin install ${path.join(root, "dist-plugin")}"`);
console.log(`[info] Tip: run "node scripts/setup-clients.mjs --all" to pre-create configs for editors not yet installed.`);
