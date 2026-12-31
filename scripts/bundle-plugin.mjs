import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outRoot = path.join(root, "dist-plugin");

// Clean previous bundle output
fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(outRoot, "dist", "indexer"), { recursive: true });

// 1. Bundle MCP server into a single fast ESM file (zero node_modules needed at runtime)
await build({
  entryPoints: [path.join(root, "src", "server.ts")],
  outfile: path.join(outRoot, "dist", "server.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:*"],
  banner: {
    js: `import { createRequire as __cgCreateRequire } from "node:module"; const require = __cgCreateRequire(import.meta.url);`,
  },
});

// 2. Bundle graph-db for hook-runner.mjs
await build({
  entryPoints: [path.join(root, "src", "indexer", "graph-db.ts")],
  outfile: path.join(outRoot, "dist", "indexer", "graph-db.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:*"],
});

// 3. Bundle standalone universal Live Viewer CLI
await build({
  entryPoints: [path.join(root, "src", "cli.ts")],
  outfile: path.join(outRoot, "dist", "cli.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:*"],
});

// 3. Copy plugin manifest & static assets only (no node_modules, no src)
const copyItems = [
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "README.md",
  "assets",
  "skills",
  "scripts",
  "ui",
];

for (const item of copyItems) {
  const src = path.join(root, item);
  const dst = path.join(outRoot, item);
  if (item === "scripts") {
    fs.mkdirSync(dst, { recursive: true });
    fs.copyFileSync(
      path.join(src, "hook-runner.mjs"),
      path.join(dst, "hook-runner.mjs"),
    );
    fs.copyFileSync(
      path.join(src, "php-tokenize.php"),
      path.join(dst, "php-tokenize.php"),
    );
    fs.copyFileSync(
      path.join(src, "py-tokenize.py"),
      path.join(dst, "py-tokenize.py"),
    );
    continue;
  }
  fs.cpSync(src, dst, { recursive: true });
}

// Minimal package.json so Node treats dist/*.js as ESM
fs.writeFileSync(
  path.join(outRoot, "package.json"),
  JSON.stringify(
    {
      name: "codegraph-sentinel",
      version: "1.0.0",
      type: "module",
      private: true,
    },
    null,
    2,
  ),
);

console.log("Clean plugin bundle created at:", outRoot);
