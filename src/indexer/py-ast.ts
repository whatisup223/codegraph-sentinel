import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LanguageConfig } from "./languages.js";
import { isTestFile } from "./languages.js";
import { computeStructuralHash, type ParseResult } from "./parser.js";
import type { Confidence, EdgeKind, SymbolKind, SymbolNode } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolvePyScript(): string | null {
  const candidates = [
    path.resolve(__dirname, "..", "..", "scripts", "py-tokenize.py"),
    path.resolve(__dirname, "..", "scripts", "py-tokenize.py"),
    path.resolve(__dirname, "scripts", "py-tokenize.py"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

let pythonCmdCache: string | null | undefined;
function getPythonCmd(): string | null {
  if (pythonCmdCache !== undefined) return pythonCmdCache;
  for (const cmd of ["python", "python3", "py"]) {
    try {
      execFileSync(cmd, ["--version"], { stdio: ["ignore", "ignore", "ignore"], timeout: 2000 });
      pythonCmdCache = cmd;
      return cmd;
    } catch {
      // try next
    }
  }
  pythonCmdCache = null;
  return null;
}

function makeSymbolId(file: string, name: string, line: number, kind: SymbolKind): string {
  return `${file.replace(/\\/g, "/")}::${kind}:${name}:${line}`;
}

function extractKeywords(name: string, signature: string): string {
  return `${name} ${signature}`
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9\u0600-\u06FF_]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .flatMap((t) => t.split("_"))
    .filter((t) => t.length >= 2)
    .slice(0, 24)
    .join(" ");
}

interface PyResult {
  totalLines: number;
  symbols: Array<{
    name: string;
    kind: SymbolKind;
    line: number;
    endLine: number;
    signature: string;
    exported: boolean;
    parentName: string | null;
  }>;
  imports: string[];
  relations: Array<{
    sourceName: string;
    targetName: string;
    kind: EdgeKind;
    line: number;
    confidence: Confidence;
    targetOwner: string | null;
  }>;
  dbQueries: Array<{ table: string; op: string; sourceName: string; line: number }>;
  apiCalls: Array<{ method: string; path: string; sourceName: string; line: number }>;
}

/**
 * Batch-parses Python files using Python's built-in `ast` module.
 */
export function parsePythonFilesBatch(
  entries: Array<{ absPath: string; relPath: string; content: string; lang: LanguageConfig }>,
): Map<string, ParseResult> {
  const out = new Map<string, ParseResult>();
  const pyCmd = getPythonCmd();
  const scriptPath = resolvePyScript();
  if (!entries.length || !pyCmd || !scriptPath) return out;

  const CHUNK_SIZE = 100;
  for (let start = 0; start < entries.length; start += CHUNK_SIZE) {
    const chunk = entries.slice(start, start + CHUNK_SIZE);
    let raw = "";
    try {
      raw = execFileSync(pyCmd, [scriptPath], {
        input: JSON.stringify(chunk.map((e) => e.absPath)),
        encoding: "utf8",
        maxBuffer: 20 * 1024 * 1024,
        timeout: 25000,
      });
    } catch {
      continue;
    }

    let parsedMap: Record<string, PyResult>;
    try {
      parsedMap = JSON.parse(raw) as Record<string, PyResult>;
    } catch {
      continue;
    }

    for (const entry of chunk) {
      const data = parsedMap[entry.absPath];
      if (!data) continue;
      const normFile = entry.relPath.replace(/\\/g, "/");
      const rawLines = entry.content.split(/\r?\n/);
      const fileIsTest = isTestFile(normFile, entry.lang);
      const fileSymbolName = path.posix.basename(normFile);

      const symbols: SymbolNode[] = [
        {
          id: makeSymbolId(normFile, fileSymbolName, 1, "file"),
          name: fileSymbolName,
          kind: "file",
          language: "python",
          file: normFile,
          line: 1,
          endLine: data.totalLines || rawLines.length,
          signature: normFile,
          exported: true,
          isTest: fileIsTest,
          structuralHash: computeStructuralHash(entry.content.slice(0, 4000)),
          tokenKeywords: extractKeywords(fileSymbolName, normFile),
        },
      ];

      for (const s of data.symbols) {
        const body = rawLines.slice(Math.max(0, s.line - 1), s.endLine).join("\n");
        symbols.push({
          id: makeSymbolId(normFile, s.name, s.line, s.kind),
          name: s.name,
          kind: s.kind,
          language: "python",
          file: normFile,
          line: s.line,
          endLine: s.endLine,
          signature: s.signature,
          exported: s.exported,
          isTest: fileIsTest || /^(test|spec)[A-Z_]/i.test(s.name),
          structuralHash: computeStructuralHash(body),
          tokenKeywords: extractKeywords(s.name, s.signature),
          parentName: s.parentName ?? undefined,
        });
      }

      out.set(entry.absPath, {
        symbols,
        imports: data.imports,
        relations: data.relations.map((r) => ({
          sourceName: r.sourceName,
          sourceFile: normFile,
          targetName: r.targetName,
          kind: r.kind,
          confidence: r.confidence,
          line: r.line,
          targetOwner: r.targetOwner ?? undefined,
        })),
        apiCalls: data.apiCalls,
        dbQueries: data.dbQueries,
      });
    }
  }
  return out;
}
