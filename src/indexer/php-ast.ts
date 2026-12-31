import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LanguageConfig } from "./languages.js";
import { isTestFile } from "./languages.js";
import { computeStructuralHash, type ParseResult } from "./parser.js";
import { parseJsWithAcorn } from "./js-ast.js";
import { LANGUAGES } from "./languages.js";
import type { Confidence, EdgeKind, RawRelation, SymbolKind, SymbolNode } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolvePhpTokenizerScript(): string | null {
  const candidates = [
    path.resolve(__dirname, "..", "..", "scripts", "php-tokenize.php"),
    path.resolve(__dirname, "..", "scripts", "php-tokenize.php"),
    path.resolve(__dirname, "scripts", "php-tokenize.php"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

let phpAvailableCache: boolean | null = null;

export function isPhpAvailable(): boolean {
  if (phpAvailableCache !== null) return phpAvailableCache;
  try {
    execFileSync("php", ["-v"], { stdio: ["ignore", "ignore", "ignore"], timeout: 2000 });
    phpAvailableCache = true;
  } catch {
    phpAvailableCache = false;
  }
  return phpAvailableCache;
}

interface PhpTokenFileResult {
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
  dbQueries: Array<{
    table: string;
    op: string;
    sourceName: string;
    line: number;
  }>;
  apiCalls: Array<{
    method: string;
    path: string;
    sourceName: string;
    line: number;
  }>;
  inlineScripts?: Array<{
    startLine: number;
    code: string;
  }>;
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

/**
 * Batch-parses PHP files using PHP's native Zend Engine token_get_all().
 * Returns a Map<absPath, ParseResult>. If PHP CLI is unavailable, returns an empty map.
 */
export function parsePhpFilesBatch(
  entries: Array<{ absPath: string; relPath: string; content: string; lang: LanguageConfig }>,
): Map<string, ParseResult> {
  const out = new Map<string, ParseResult>();
  if (entries.length === 0 || !isPhpAvailable()) return out;

  const scriptPath = resolvePhpTokenizerScript();
  if (!scriptPath) return out;

  const CHUNK_SIZE = 120;
  for (let start = 0; start < entries.length; start += CHUNK_SIZE) {
    const chunk = entries.slice(start, start + CHUNK_SIZE);
    const absPaths = chunk.map((e) => e.absPath);
    let rawJson = "";
    try {
      rawJson = execFileSync("php", [scriptPath], {
        input: JSON.stringify(absPaths),
        encoding: "utf8",
        maxBuffer: 24 * 1024 * 1024,
        timeout: 30000,
      });
    } catch {
      continue;
    }

    let parsedMap: Record<string, PhpTokenFileResult>;
    try {
      parsedMap = JSON.parse(rawJson) as Record<string, PhpTokenFileResult>;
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
          language: "php",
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

      // Auto-register plain PHP API endpoints
      if (/(^|\/)api\/.*\.php$/i.test(normFile)) {
        const endpointPath = `/${normFile.replace(/^\/+/, "")}`;
        symbols.push({
          id: makeSymbolId(normFile, `ANY ${endpointPath}`, 1, "route"),
          name: `ANY ${endpointPath}`,
          kind: "route",
          language: "php",
          file: normFile,
          line: 1,
          endLine: data.totalLines || rawLines.length,
          signature: endpointPath,
          exported: true,
          isTest: false,
          structuralHash: computeStructuralHash(endpointPath),
          tokenKeywords: extractKeywords(endpointPath, normFile),
        });
      }

      for (const s of data.symbols) {
        const body = rawLines.slice(Math.max(0, s.line - 1), s.endLine).join("\n");
        symbols.push({
          id: makeSymbolId(normFile, s.name, s.line, s.kind),
          name: s.name,
          kind: s.kind,
          language: "php",
          file: normFile,
          line: s.line,
          endLine: s.endLine,
          signature: s.signature,
          exported: s.exported,
          isTest: fileIsTest || /^(test|it|spec)[A-Z_]/i.test(s.name),
          structuralHash: computeStructuralHash(body),
          tokenKeywords: extractKeywords(s.name, s.signature),
          parentName: s.parentName ?? undefined,
        });
      }

      const relations: RawRelation[] = data.relations.map((r) => ({
        sourceName: r.sourceName,
        sourceFile: normFile,
        targetName: r.targetName,
        kind: r.kind,
        confidence: r.confidence,
        line: r.line,
        targetOwner: r.targetOwner ?? undefined,
      }));
      const apiCalls = [...data.apiCalls];
      const dbQueries = [...data.dbQueries];

      // Parse inline <script> blocks inside .php templates as JavaScript (preserving exact line numbers)
      if (Array.isArray(data.inlineScripts) && data.inlineScripts.length > 0) {
        const jsLang = LANGUAGES.find((l) => l.id === "javascript");
        if (jsLang) {
          const seenSym = new Set(symbols.map((s) => `${s.name}:${s.line}`));
          for (const script of data.inlineScripts) {
            const linePad = "\n".repeat(Math.max(0, script.startLine - 1));
            // Mask embedded PHP tags while keeping exact line breaks so Acorn parses cleanly
            const maskedJs = script.code.replace(/<\?(?:php|=)?[\s\S]*?(?:\?>|$)/gi, (m) =>
              m.replace(/[^\n]/g, " "),
            );
            const jsParsed = parseJsWithAcorn(normFile, linePad + maskedJs, jsLang);
            if (!jsParsed) continue;
            for (const jsSym of jsParsed.symbols) {
              if (jsSym.kind === "file") continue;
              const k = `${jsSym.name}:${jsSym.line}`;
              if (seenSym.has(k)) continue;
              seenSym.add(k);
              symbols.push({ ...jsSym, id: makeSymbolId(normFile, jsSym.name, jsSym.line, jsSym.kind) });
            }
            for (const jr of jsParsed.relations) {
              // Skip top-level inline <script> calls attributed to the `.php` filename node
              // to prevent JS calls like `params.set()` from being tagged as PHP file calls.
              if (jr.sourceName === path.posix.basename(normFile)) continue;
              relations.push(jr);
            }
          }
        }
      }

      out.set(entry.absPath, {
        symbols,
        imports: data.imports,
        relations,
        apiCalls,
        dbQueries,
      });
    }
  }

  return out;
}
