import { stripTypeScriptTypes } from "node:module";
import type { LanguageConfig } from "./languages.js";
import { parseJsWithAcorn } from "./js-ast.js";
import { computeStructuralHash, parseSourceFile, type ParseResult } from "./parser.js";
import type { SymbolNode } from "./types.js";

function extractTsOnlyDeclarations(filePath: string, source: string, lang: LanguageConfig): SymbolNode[] {
  const normFile = filePath.replace(/\\/g, "/");
  const lines = source.split(/\r?\n/);
  const out: SymbolNode[] = [];
  const re = /^\s*(export\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)\b/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(re);
    if (!m) continue;
    const exported = Boolean(m[1]);
    const kind = m[2] as "interface" | "type" | "enum";
    const name = m[3];
    const startLine = i + 1;
    let endLine = startLine;
    if (line.includes("{")) {
      let depth = 0;
      let seen = false;
      for (let j = i; j < Math.min(lines.length, i + 160); j++) {
        for (const ch of lines[j]) {
          if (ch === "{") { depth++; seen = true; }
          else if (ch === "}") { depth--; if (seen && depth <= 0) { endLine = j + 1; break; } }
        }
        if (seen && depth <= 0) break;
      }
    }
    const sig = line.trim().slice(0, 180);
    const body = lines.slice(i, endLine).join("\n");
    out.push({
      id: `${normFile}::${kind}:${name}:${startLine}`,
      name,
      kind,
      language: lang.id,
      file: normFile,
      line: startLine,
      endLine,
      signature: sig,
      exported,
      isTest: false,
      structuralHash: computeStructuralHash(body),
      tokenKeywords: `${name} ${sig}`.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().slice(0, 120),
    });
  }
  return out;
}

/**
 * Parses TypeScript (.ts/.mts/.cts) using Node's native `stripTypeScriptTypes()`
 * (preserving exact line numbers) fed directly into Acorn's full JS AST parser,
 * plus extracts TS-only declarations (interface / type / enum).
 * Falls back cleanly to `parseSourceFile()` for TSX/JSX syntax.
 */
export function parseTsWithCompilerApi(
  filePath: string,
  source: string,
  lang: LanguageConfig,
): ParseResult {
  if (/\.(tsx|jsx)$/i.test(filePath)) {
    return parseSourceFile(filePath, source, lang);
  }
  let stripped = "";
  try {
    stripped = stripTypeScriptTypes(source, { mode: "strip" });
  } catch {
    return parseSourceFile(filePath, source, lang);
  }
  const astResult = parseJsWithAcorn(filePath, stripped, lang);
  if (!astResult) {
    return parseSourceFile(filePath, source, lang);
  }
  const tsOnly = extractTsOnlyDeclarations(filePath, source, lang);
  if (tsOnly.length > 0) {
    astResult.symbols.push(...tsOnly);
  }
  return astResult;
}
