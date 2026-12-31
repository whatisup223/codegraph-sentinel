import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { CodeGraphDB } from "./indexer/graph-db.js";
import { getGitChangedFiles, getRecentFixes } from "./indexer/git-history.js";
import { runScopedSyntaxGate } from "./indexer/syntax-gate.js";
import { computeStructuralHash } from "./indexer/parser.js";
import { startLiveServer, type LiveServerHandle } from "./viewer/live-server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.resolve(__dirname, "..", "ui", "live-map.html");
const UI_RESOURCE_URI = "ui://codegraph-sentinel/live-map.html";

const DATA_DIR = process.env.CODEGRAPH_DATA_DIR || undefined;
const DEFAULT_WORKSPACE = process.env.CODEGRAPH_WORKSPACE || process.cwd();

const dbPool = new Map<string, CodeGraphDB>();
let liveViewer: LiveServerHandle | null = null;

function getDb(workspace?: string): CodeGraphDB {
  const resolved = path.resolve(workspace || DEFAULT_WORKSPACE);
  let db = dbPool.get(resolved);
  if (!db) {
    db = new CodeGraphDB(resolved, DATA_DIR);
    dbPool.set(resolved, db);
  }
  return db;
}

function ensureIndexed(db: CodeGraphDB): void {
  const stats = db.getStats();
  if (stats.totalFiles === 0) {
    db.indexWorkspace(false);
  }
}

function textResult(data: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

function compactText(text: string): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text", text }],
  };
}

const server = new McpServer({
  name: "codegraph-sentinel",
  version: "1.0.0",
});

// Register the interactive live map MCP App HTML resource
server.registerResource(
  "live-map",
  UI_RESOURCE_URI,
  {
    title: "CodeGraph Sentinel — Live Map",
    description: "Real-time interactive bilingual (EN/AR) code knowledge graph side panel",
    mimeType: "text/html;profile=mcp-app",
  },
  async () => {
    const html = fs.readFileSync(UI_HTML_PATH, "utf8");
    return {
      contents: [
        {
          uri: UI_RESOURCE_URI,
          mimeType: "text/html;profile=mcp-app",
          text: html,
        },
      ],
    };
  },
);

// 1. cg_index
server.registerTool(
  "cg_index",
  {
    title: "Index Workspace Graph",
    description:
      "Incrementally index all supported source files in a workspace into the local SQLite code knowledge graph.",
    inputSchema: {
      workspace: z.string().optional().describe("Absolute workspace path (defaults to cwd)"),
      force: z.boolean().optional().describe("Force full re-index even if unchanged"),
    },
  },
  async ({ workspace, force }) => {
    const db = getDb(workspace);
    const res = db.indexWorkspace(Boolean(force));
    return compactText(
      [
        `Indexed: ${res.indexedFiles} | Skipped: ${res.skippedFiles} | Removed: ${res.removedFiles} (${res.durationMs}ms)`,
        `Totals: ${res.stats.totalFiles} files, ${res.stats.totalSymbols} symbols, ${res.stats.totalEdges} edges`,
        `Languages: ${Object.entries(res.stats.languages).map(([k, v]) => `${k}(${v})`).join(", ") || "none"}`,
      ].join("\n"),
    );
  },
);

// 2. cg_prepare_task (Token-saving context card for small & large models)
server.registerTool(
  "cg_prepare_task",
  {
    title: "Prepare Compact Task Card",
    description:
      "Build a minimal, token-saving context card before editing: target symbols, reusable helpers, impacted callers, tests, and prior git fixes.",
    inputSchema: {
      goal: z.string().describe("What you need to implement, refactor, or fix"),
      workspace: z.string().optional().describe("Workspace root path"),
    },
  },
  async ({ goal, workspace }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    const targets = db.searchSymbols(goal, 8).filter((s) => s.kind !== "file");
    const primary = targets[0];
    const impacted = primary ? db.getImpactRadius(primary.id, 2).slice(0, 12) : [];
    const similar = db.findSimilar({ nameOrQuery: goal, limit: 5 });
    const fixes = primary
      ? getRecentFixes(db.workspace, { file: primary.file, symbol: primary.name, limit: 5 })
      : { isGitRepo: false, commits: [] };

    if (primary) {
      db.setSymbolStatus(primary.id, "inspecting");
      db.markImpacted(primary.id, 2);
      db.recordEvent({
        action: "inspect",
        symbolId: primary.id,
        file: primary.file,
        label: `Prepared task around ${primary.name}`,
        status: "inspecting",
      });
    }

    const lines: string[] = [
      `# Task Card`,
      `Goal: ${goal}`,
      ``,
      `## Target Symbols (${targets.length})`,
      ...targets.map((t) => `- [${t.kind}] ${t.name} — ${t.file}:${t.line}-${t.endLine} (${t.signature.slice(0, 90)})`),
      ``,
      `## Impact Radius (${impacted.length})`,
      ...(impacted.length
        ? impacted.map(
            (i) => `- hop:${i.depth} [${i.confidence}] ${i.name} (${i.edgeKind}) — ${i.file}:${i.line}`,
          )
        : ["- No direct upstream callers detected."]),
      ``,
      `## Existing Similar Logic (Check Before Writing New Code)`,
      ...(similar.length
        ? similar.map(
            (s) => `- (${Math.round(s.score * 100)}% ${s.reason}) ${s.name} — ${s.file}:${s.line}`,
          )
        : ["- None matched."]),
    ];

    if (fixes.commits.length > 0) {
      lines.push(``, `## Recent Git History`);
      for (const c of fixes.commits) {
        lines.push(`- ${c.hash} ${c.date} ${c.isFix ? "[FIX] " : ""}${c.subject}`);
      }
      if (fixes.warning) lines.push(`> WARNING: ${fixes.warning}`);
    }

    return compactText(lines.join("\n"));
  },
);

// 3. cg_trace_symbol
server.registerTool(
  "cg_trace_symbol",
  {
    title: "Trace Symbol Relationships",
    description:
      "Inspect a function, class, route, or model's signature, line range, callers, and callees. Marks it active on the live map.",
    inputSchema: {
      symbol: z.string().describe("Symbol name, ID, or search query"),
      workspace: z.string().optional(),
      markEditing: z.boolean().optional().describe("Mark this symbol as currently being edited"),
    },
  },
  async ({ symbol, workspace, markEditing }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    const target = db.getSymbolByIdOrName(symbol);
    if (!target) {
      return compactText(`Symbol not found: "${symbol}"`);
    }

    const { callers, callees } = db.getNeighbors(target.id);
    const status = markEditing ? "editing" : "inspecting";
    db.setSymbolStatus(target.id, status);
    if (markEditing) {
      db.markImpacted(target.id, 2);
    }
    db.recordEvent({
      action: markEditing ? "edit" : "inspect",
      symbolId: target.id,
      file: target.file,
      label: `${markEditing ? "Editing" : "Inspecting"} ${target.name} (${target.file}:${target.line})`,
      status,
    });

    return textResult({
      symbol: {
        id: target.id,
        name: target.name,
        kind: target.kind,
        language: target.language,
        file: target.file,
        lines: `${target.line}-${target.endLine}`,
        signature: target.signature,
        status,
      },
      callers: callers.map((c) => ({
        name: c.sourceName,
        file: c.sourceFile,
        kind: c.kind,
        confidence: c.confidence,
        line: c.line,
      })),
      callees: callees.map((c) => ({
        name: c.targetName,
        file: c.targetFile,
        kind: c.kind,
        confidence: c.confidence,
        line: c.line,
      })),
    });
  },
);

// 4. cg_impact_radius
server.registerTool(
  "cg_impact_radius",
  {
    title: "Calculate Impact Radius",
    description:
      "Compute every upstream caller, consumer, and test affected by changing a symbol, grouped by hop depth and confidence (exact vs inferred).",
    inputSchema: {
      symbol: z.string().describe("Symbol name or ID"),
      depth: z.number().int().min(1).max(4).optional().describe("Max traversal depth (default 2)"),
      workspace: z.string().optional(),
    },
  },
  async ({ symbol, depth = 2, workspace }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    const target = db.getSymbolByIdOrName(symbol);
    if (!target) {
      return compactText(`Symbol not found: "${symbol}"`);
    }

    const impacted = db.getImpactRadius(target.id, depth);
    db.setSymbolStatus(target.id, "editing");
    const markedCount = db.markImpacted(target.id, depth);
    db.recordEvent({
      action: "impact",
      symbolId: target.id,
      file: target.file,
      label: `Impact radius for ${target.name}: ${impacted.length} connected (${markedCount} flagged)`,
      status: "impacted",
    });

    return textResult({
      target: `${target.name} (${target.file}:${target.line})`,
      depth,
      totalImpacted: impacted.length,
      exactCount: impacted.filter((i) => i.confidence === "exact").length,
      inferredCount: impacted.filter((i) => i.confidence === "inferred").length,
      items: impacted,
    });
  },
);

// 5. cg_find_similar
server.registerTool(
  "cg_find_similar",
  {
    title: "Find Duplicate / Similar Logic",
    description:
      "Check whether a function, helper, or patch with matching structure or purpose already exists before writing new code.",
    inputSchema: {
      nameOrQuery: z.string().describe("Proposed function name or short description"),
      codeSnippet: z.string().optional().describe("Optional draft code snippet for structural hash matching"),
      workspace: z.string().optional(),
    },
  },
  async ({ nameOrQuery, codeSnippet, workspace }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    const structuralHash = codeSnippet ? computeStructuralHash(codeSnippet) : undefined;
    const matches = db.findSimilar({ nameOrQuery, structuralHash, limit: 8 });

    if (matches.length > 0 && matches[0].score >= 0.7) {
      db.setSymbolStatus(matches[0].id, "duplicate");
      db.recordEvent({
        action: "duplicate",
        symbolId: matches[0].id,
        file: matches[0].file,
        label: `Similar existing symbol: ${matches[0].name} (${Math.round(matches[0].score * 100)}%)`,
        status: "duplicate",
      });
    }

    return textResult({
      query: nameOrQuery,
      duplicateRisk: matches.some((m) => m.score >= 0.7) ? "high" : matches.length > 0 ? "medium" : "low",
      matches,
    });
  },
);

// 6. cg_recent_fixes
server.registerTool(
  "cg_recent_fixes",
  {
    title: "Check Recent Git Fixes",
    description:
      "Inspect recent Git commits and prior bug fixes touching a file or symbol so you do not revert or repeat an existing fix.",
    inputSchema: {
      file: z.string().optional().describe("Relative file path"),
      symbol: z.string().optional().describe("Symbol name to search with git log -S"),
      limit: z.number().int().min(1).max(30).optional(),
      workspace: z.string().optional(),
    },
  },
  async ({ file, symbol, limit, workspace }) => {
    const db = getDb(workspace);
    const result = getRecentFixes(db.workspace, { file, symbol, limit });
    return textResult(result);
  },
);

// 7. cg_get_slice (Token-saving exact line reader)
server.registerTool(
  "cg_get_slice",
  {
    title: "Read Exact Symbol Slice",
    description:
      "Read only the exact line range of a symbol instead of loading an entire file into context.",
    inputSchema: {
      symbol: z.string().describe("Symbol name or ID"),
      contextLines: z.number().int().min(0).max(20).optional().describe("Extra surrounding lines (default 3)"),
      workspace: z.string().optional(),
    },
  },
  async ({ symbol, contextLines = 3, workspace }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    const target = db.getSymbolByIdOrName(symbol);
    if (!target) {
      return compactText(`Symbol not found: "${symbol}"`);
    }

    const abs = path.join(db.workspace, target.file);
    let content: string;
    try {
      content = fs.readFileSync(abs, "utf8");
    } catch {
      return compactText(`Could not read file: ${target.file}`);
    }

    const lines = content.split(/\r?\n/);
    const start = Math.max(1, target.line - contextLines);
    const end = Math.min(lines.length, target.endLine + contextLines);
    const slice = lines
      .slice(start - 1, end)
      .map((l, idx) => `${start + idx}: ${l}`)
      .join("\n");

    db.setSymbolStatus(target.id, "inspecting");
    db.recordEvent({
      action: "inspect",
      symbolId: target.id,
      file: target.file,
      label: `Sliced ${target.name} (${end - start + 1} lines)`,
      status: "inspecting",
    });

    return compactText(`// ${target.file}:${start}-${end} (${target.kind} ${target.name})\n${slice}`);
  },
);

// 8. cg_checklist
server.registerTool(
  "cg_checklist",
  {
    title: "Verification Checklist",
    description:
      "Show editing, inspecting, unreviewed impacted, duplicate-flagged, and verified symbols before finishing a task. Can also mark a symbol verified or reset.",
    inputSchema: {
      workspace: z.string().optional(),
      markVerified: z.string().optional().describe("Symbol name or ID to mark as verified"),
      reset: z.boolean().optional().describe("Reset session statuses back to idle"),
    },
  },
  async ({ workspace, markVerified, reset }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    if (reset) {
      db.resetSessionStatuses();
    }
    if (markVerified) {
      const sym = db.getSymbolByIdOrName(markVerified);
      if (sym) {
        db.setSymbolStatus(sym.id, "verified");
        db.recordEvent({
          action: "verify",
          symbolId: sym.id,
          file: sym.file,
          label: `Verified ${sym.name}`,
          status: "verified",
        });
      }
    }

    return textResult(db.getChecklist());
  },
);

// 8.5. cg_detect_changes (Git diff -> affected symbols & impact radius before commit)
server.registerTool(
  "cg_detect_changes",
  {
    title: "Detect Changes Impact",
    description:
      "Map current git modified/untracked files onto the knowledge graph to show every changed symbol and upstream caller/test affected before committing.",
    inputSchema: {
      workspace: z.string().optional(),
      depth: z.number().int().min(1).max(3).optional(),
    },
  },
  async ({ workspace, depth = 2 }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    const gitRes = getGitChangedFiles(db.workspace);
    if (!gitRes.isGitRepo) {
      return compactText("Workspace is not a Git repository.");
    }
    if (gitRes.files.length === 0) {
      return compactText("Clean working tree: no modified files detected.");
    }

    const impactedMap = new Map<string, { name: string; file: string; line: number; depth: number; confidence: string }>();
    const touchedSymbols: Array<{ name: string; kind: string; file: string; line: number }> = [];

    for (const f of gitRes.files.slice(0, 40)) {
      const syms = db.searchSymbols(f.file, 25).filter((s) => s.file === f.file && s.kind !== "file");
      for (const s of syms) {
        touchedSymbols.push({ name: s.name, kind: s.kind, file: s.file, line: s.line });
        db.setSymbolStatus(s.id, "editing");
        const imp = db.getImpactRadius(s.id, depth);
        for (const item of imp) {
          if (!impactedMap.has(item.id)) {
            impactedMap.set(item.id, {
              name: item.name,
              file: item.file,
              line: item.line,
              depth: item.depth,
              confidence: item.confidence,
            });
          }
        }
      }
    }

    const syntaxChecks = runScopedSyntaxGate(
      db.workspace,
      gitRes.files.map((f) => f.file),
    );
    const syntaxErrors = syntaxChecks.filter((s) => !s.ok);

    return textResult({
      changedFiles: gitRes.files,
      touchedSymbolCount: touchedSymbols.length,
      touchedSymbols: touchedSymbols.slice(0, 50),
      impactedCount: impactedMap.size,
      impacted: [...impactedMap.values()].slice(0, 60),
      syntaxErrorCount: syntaxErrors.length,
      syntaxChecks,
    });
  },
);

// 8.6. cg_health (Architecture health report: cycles, unreferenced symbols, hot files, dynamic refs)
server.registerTool(
  "cg_health",
  {
    title: "Architecture Health Report",
    description:
      "Detect circular import dependencies, potentially unreferenced/dead symbols, high-coupling hot files, and dynamic runtime references.",
    inputSchema: {
      workspace: z.string().optional(),
    },
  },
  async ({ workspace }) => {
    const db = getDb(workspace);
    ensureIndexed(db);
    return textResult(db.getArchitectureHealth());
  },
);

// 9. cg_live_map (MCP App Entrypoint for Antigravity aux_pane + global sidebar)
server.registerTool(
  "cg_live_map",
  {
    title: "Open Live CodeGraph Map",
    description:
      "Open the interactive real-time bilingual (EN/AR) code knowledge graph in the Antigravity side panel or full workspace view.",
    inputSchema: {
      workspace: z.string().optional().describe("Workspace path to visualize"),
      lang: z.enum(["ar", "en"]).optional().describe("Initial UI language"),
    },
    _meta: {
      ui: {
        resourceUri: UI_RESOURCE_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "CodeGraph Live", tabKey: "resourceUri" },
          { type: "global", title: "CodeGraph Sentinel" },
        ],
      },
    },
  },
  async ({ workspace, lang }) => {
    const db = getDb(workspace);
    ensureIndexed(db);

    let viewerUrl = "";
    try {
      if (!liveViewer || liveViewer.workspace !== db.workspace) {
        if (liveViewer) liveViewer.close();
        liveViewer = await startLiveServer({
          workspace: db.workspace,
          dataDir: DATA_DIR,
          port: 4177,
          openBrowser: true,
        });
      }
      viewerUrl = liveViewer.url;
    } catch {
      viewerUrl = "";
    }

    const snapshot = db.getLiveSnapshot(0, 65);
    return textResult({
      viewerUrl,
      note: viewerUrl
        ? `Live interactive map is open at ${viewerUrl} (works with Antigravity, Kilo Code, Cursor, Claude Code, OpenCode).`
        : "Opened MCP App view.",
      workspace: db.workspace,
      lang: lang ?? "en",
      ...snapshot,
    });
  },
);

// 10. cg_live_delta (App-only helper: ZERO LLM tokens used when UI polls for live changes)
server.registerTool(
  "cg_live_delta",
  {
    title: "Live Map Delta",
    description: "App-only endpoint that streams graph state updates to the live UI without consuming LLM tokens.",
    inputSchema: {
      workspace: z.string().optional(),
      sinceSeq: z.number().int().min(0).optional(),
      maxNodes: z.number().int().min(10).max(120).optional(),
      action: z.enum(["poll", "reindex", "reset"]).optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ workspace, sinceSeq = 0, maxNodes = 65, action = "poll" }) => {
    const db = getDb(workspace);
    if (action === "reindex") {
      db.indexWorkspace(false);
    } else if (action === "reset") {
      db.resetSessionStatuses();
    } else {
      ensureIndexed(db);
    }
    return textResult(db.getLiveSnapshot(sinceSeq, maxNodes));
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
