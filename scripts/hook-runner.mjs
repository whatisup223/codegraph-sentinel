import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const phase = process.argv[2] || "post";

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

function findFilePath(input) {
  if (!input || typeof input !== "object") return null;
  for (const key of [
    "path",
    "filePath",
    "file",
    "file_path",
    "AbsolutePath",
    "absolutePath",
    "TargetFile",
    "targetFile",
    "target_file",
    "SearchPath",
    "searchPath",
  ]) {
    if (typeof input[key] === "string" && input[key].trim()) {
      return input[key].trim();
    }
  }
  return null;
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    process.exit(0);
  }

  const cwd = payload.cwd || process.env.CODEGRAPH_WORKSPACE || process.cwd();
  const dataDir = process.env.CODEGRAPH_DATA_DIR || undefined;
  const distDbPath = path.resolve(__dirname, "..", "dist", "indexer", "graph-db.js");

  if (!fs.existsSync(distDbPath)) {
    process.exit(0);
  }

  let db;
  try {
    const { CodeGraphDB } = await import(new URL(`file:///${distDbPath.replace(/\\/g, "/")}`).href);
    db = new CodeGraphDB(cwd, dataDir);

    const toolName = String(payload.tool_name || payload.toolName || "").toLowerCase();
    const toolInput = payload.tool_input || payload.toolInput || payload.args || {};
    const targetFile = findFilePath(toolInput);
    const relFile = targetFile
      ? path.isAbsolute(targetFile)
        ? path.relative(cwd, targetFile).replace(/\\/g, "/")
        : targetFile.replace(/\\/g, "/")
      : null;

    if (phase === "pre" && relFile) {
      const isEdit = /edit|write/.test(toolName);
      const status = isEdit ? "editing" : "inspecting";
      db.setFileStatus(relFile, status);

      // Find the primary symbol in this file so Live Trail & Auto-Follow lock onto it
      let primarySymId = undefined;
      try {
        const syms = db.searchSymbols(path.basename(relFile, path.extname(relFile)), 8)
          .filter((s) => s.file === relFile && s.kind !== "file");
        const chosen = syms[0];
        if (chosen) {
          primarySymId = chosen.id;
          // Propagate hop-1 impact wave so connected functions light up in real time
          db.markImpacted(chosen.id, isEdit ? 2 : 1);
        }
      } catch {}

      db.recordEvent({
        action: isEdit ? "edit" : "inspect",
        symbolId: primarySymId,
        file: relFile,
        label: `${isEdit ? "Editing" : "Inspecting"} ${path.basename(relFile)}`,
        status,
      });

      if (isEdit) {
        const checklist = db.getChecklist();
        if (checklist.impactedPending.length > 0) {
          const msg = `[CodeGraph] ${checklist.impactedPending.length} connected symbol(s) may be affected. Use cg_checklist after editing to verify coverage.`;
          process.stdout.write(JSON.stringify({ additionalContext: msg }));
        }
      }
    } else if (phase === "post" && relFile) {
      if (/edit|write/.test(toolName)) {
        db.indexWorkspace(false);
        db.setFileStatus(relFile, "verified");
        db.recordEvent({
          action: "verify",
          file: relFile,
          label: `Re-indexed ${path.basename(relFile)}`,
          status: "verified",
        });
      }
    } else if (phase === "stop") {
      const checklist = db.getChecklist();
      if (checklist.impactedPending.length > 0) {
        const names = checklist.impactedPending.slice(0, 5).map((i) => i.name).join(", ");
        db.recordEvent({
          action: "impact",
          label: `Pending review: ${names}`,
          status: "impacted",
        });
      }
    }
  } catch {
    // Hooks must never block or crash the host harness
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

main();
