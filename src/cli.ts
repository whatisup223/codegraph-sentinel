import path from "node:path";
import { startLiveServer } from "./viewer/live-server.js";

const args = process.argv.slice(2);
let workspace = process.cwd();
let port = 4177;
let openBrowser = true;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--port" && args[i + 1]) {
    port = Number(args[i + 1]) || 4177;
    i++;
  } else if (a === "--no-open") {
    openBrowser = false;
  } else if (!a.startsWith("-")) {
    workspace = path.resolve(a);
  }
}

const handle = await startLiveServer({
  workspace,
  port,
  openBrowser,
});

console.log(`CodeGraph Sentinel Live Viewer running`);
console.log(`  URL:       ${handle.url}`);
console.log(`  Workspace: ${handle.workspace}`);
console.log(`  Mode:      Universal (works with Antigravity, Kilo Code, Cursor, Claude Code, OpenCode)`);
console.log(`  Watching file changes + SQLite MCP/hook events in real time...`);
console.log(`  Press Ctrl+C to stop.`);

process.on("SIGINT", () => {
  handle.close();
  process.exit(0);
});
