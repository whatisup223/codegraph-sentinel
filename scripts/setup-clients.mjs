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
  // Strip single-line comments only if outside strings (simple JSONC support)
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

if (!fs.existsSync(serverEntry)) {
  console.error(`Error: Bundled server not found at ${serverEntry}. Run "npm run bundle" first.`);
  process.exit(1);
}

console.log(`CodeGraph Sentinel — Universal MCP Setup`);
console.log(`Server: ${serverEntry}\n`);

// 1. Kilo Code (~/.config/kilo/kilo.jsonc)
registerOpenCodeStyle("Kilo Code", path.join(home, ".config", "kilo", "kilo.jsonc"));

// 2. OpenCode (~/.config/opencode/opencode.json)
registerOpenCodeStyle("OpenCode", path.join(home, ".config", "opencode", "opencode.json"));

// 3. Claude Code (~/.claude.json)
registerStandardMcpStyle("Claude Code", path.join(home, ".claude.json"));

// 4. Cursor (~/.cursor/mcp.json)
registerStandardMcpStyle("Cursor", path.join(home, ".cursor", "mcp.json"));

// 5. Windsurf (~/.codeium/windsurf/mcp_config.json)
registerStandardMcpStyle("Windsurf", path.join(home, ".codeium", "windsurf", "mcp_config.json"));

// 6. Codex / Generic MCP hint
console.log(`\n[info] Google Antigravity plugin: run "agy plugin install ${path.join(root, "dist-plugin")}"`);
console.log(`[info] Done. Restart your editor(s) to load CodeGraph Sentinel MCP tools.`);
