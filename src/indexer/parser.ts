import crypto from "node:crypto";
import path from "node:path";
import type { LanguageConfig, LanguageId } from "./languages.js";
import { isTestFile } from "./languages.js";
import type { Confidence, EdgeKind, RawRelation, SymbolKind, SymbolNode } from "./types.js";

export interface ParseResult {
  symbols: SymbolNode[];
  imports: string[];
  relations: RawRelation[];
  apiCalls: Array<{ method: string; path: string; sourceName: string; line: number }>;
  dbQueries: Array<{ table: string; op: string; sourceName: string; line: number }>;
}

const STOP_CALLS = new Set([
  "if", "for", "while", "switch", "catch", "return", "throw", "new", "typeof", "sizeof",
  "alignof", "decltype", "print", "println", "printf", "sprintf", "fmt", "len", "cap",
  "make", "append", "copy", "close", "delete", "range", "select", "go", "defer",
  "require", "import", "from", "export", "async", "await", "yield", "super", "this",
  "self", "cls", "true", "false", "null", "none", "nil", "undefined", "void",
  "int", "float", "str", "string", "bool", "boolean", "list", "dict", "set", "tuple",
  "map", "array", "object", "console", "log", "warn", "error", "debug", "info",
  "assert", "expect", "describe", "it", "test", "echo", "isset", "empty", "unset",
  "die", "exit", "include", "include_once", "require_once", "elseif", "foreach",
  "match", "when", "where", "and", "or", "not", "in", "is", "as", "with", "try",
  "except", "finally", "lambda", "def", "class", "fn", "func", "function", "pub",
  "let", "var", "const", "mut", "struct", "enum", "trait", "impl", "interface",
  // Common CSS / HTML / PDO / PHP stdlib noise that caused false edges
  "rgba", "rgb", "hsla", "hsl", "calc", "url", "translate", "translatex", "translatey",
  "scale", "rotate", "linear-gradient", "radial-gradient", "var", "min", "max", "clamp",
  "prepare", "execute", "fetchall", "fetchcolumn", "fetchobject", "rowcount", "lastinsertid",
  "begintransaction", "commit", "rollback", "bindvalue", "bindparam", "query",
  "json_encode", "json_decode", "htmlspecialchars", "htmlentities", "strip_tags",
  "str_replace", "preg_replace", "preg_match", "preg_match_all", "preg_split",
  "substr", "strlen", "strpos", "strtolower", "strtoupper", "trim", "ltrim", "rtrim",
  "explode", "implode", "count", "in_array", "array_map", "array_filter", "array_merge",
  "array_keys", "array_values", "array_key_exists", "is_array", "is_string", "is_numeric",
  "is_null", "is_object", "is_bool", "is_int", "intval", "floatval", "strval",
  "date", "time", "strtotime", "mktime", "file_get_contents", "file_put_contents",
  "file_exists", "is_file", "is_dir", "mkdir", "unlink", "header", "http_response_code",
  "session_start", "session_destroy", "setcookie", "define", "defined", "getenv",
  "error_log", "var_dump", "print_r", "ob_start", "ob_get_clean", "ob_end_clean",
  "number_format", "round", "floor", "ceil", "abs", "sprintf", "vsprintf",
]);

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

function makeSymbolId(file: string, name: string, line: number, kind: SymbolKind): string {
  const norm = normalizePath(file);
  return `${norm}::${kind}:${name}:${line}`;
}

function extractKeywords(name: string, signature: string): string {
  const raw = `${name} ${signature}`
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9\u0600-\u06FF_]+/g, " ")
    .toLowerCase();
  const parts = raw
    .split(/\s+/)
    .flatMap((t) => t.split("_"))
    .filter((t) => t.length >= 2 && !STOP_CALLS.has(t));
  return [...new Set(parts)].slice(0, 24).join(" ");
}

/**
 * Computes a normalized structural fingerprint of a code body.
 * Strips whitespace, comments, string literals, and numeric literals so
 * structurally identical functions match even with different variable names.
 */
export function computeStructuralHash(body: string): string {
  const skeleton = body
    .replace(/\/\/.*$/gm, "")
    .replace(/#.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, "STR")
    .replace(/\b\d+(?:\.\d+)?\b/g, "NUM")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = skeleton.match(/[{}()[\];,.:=<>!+\-*/&|?]+|[A-Za-z_]\w*/g) ?? [];
  const normalized = tokens
    .map((t) => {
      if (t === "STR" || t === "NUM") return t;
      if (/^[A-Za-z_]/.test(t) && t.length > 2 && !COMMON_KEYWORDS.has(t)) return "ID";
      return t;
    })
    .slice(0, 120)
    .join(" ");
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

const COMMON_KEYWORDS = new Set([
  "function", "return", "const", "let", "var", "async", "await", "if", "else", "for",
  "while", "switch", "case", "break", "continue", "try", "catch", "finally", "throw",
  "new", "class", "extends", "implements", "interface", "type", "enum", "def", "elif",
  "except", "with", "yield", "import", "from", "export", "default", "func", "defer",
  "range", "select", "struct", "fn", "pub", "match", "impl", "trait", "mod", "use",
  "public", "private", "protected", "static", "final", "override", "abstract", "void",
  "foreach", "elseif", "namespace", "SELECT", "INSERT", "UPDATE", "DELETE", "FROM", "WHERE",
]);

/**
 * Strips comments and string contents while preserving line breaks so line numbers remain exact.
 */
function stripNoisePreserveLines(source: string, lang: LanguageConfig): string {
  const lines = source.split(/\r?\n/);
  let inBlock = false;
  const out: string[] = [];

  for (const line of lines) {
    let cur = "";
    let i = 0;
    let inQuote: string | null = null;

    while (i < line.length) {
      const ch = line[i];
      const next = line[i + 1] ?? "";

      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          i += 2;
          cur += "  ";
          continue;
        }
        cur += " ";
        i++;
        continue;
      }

      if (inQuote) {
        if (ch === "\\") {
          cur += "  ";
          i += 2;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
        cur += " ";
        i++;
        continue;
      }

      if (lang.blockComments && ch === "/" && next === "*") {
        inBlock = true;
        i += 2;
        cur += "  ";
        continue;
      }

      let hitLineComment = false;
      for (const prefix of lang.lineComments) {
        if (line.startsWith(prefix, i)) {
          hitLineComment = true;
          break;
        }
      }
      if (hitLineComment) {
        break;
      }

      if (ch === '"' || ch === "'" || ch === "`") {
        inQuote = ch;
        cur += " ";
        i++;
        continue;
      }

      cur += ch;
      i++;
    }
    out.push(cur);
  }
  return out.join("\n");
}

function findBlockEndLine(cleanLines: string[], startIdx: number, langId: LanguageId): number {
  if (langId === "python" || langId === "ruby" || langId === "shell") {
    const baseIndent = (cleanLines[startIdx].match(/^\s*/)?.[0].length ?? 0);
    let lastNonEmpty = startIdx;
    for (let i = startIdx + 1; i < Math.min(cleanLines.length, startIdx + 250); i++) {
      const line = cleanLines[i];
      if (!line.trim()) continue;
      const indent = line.match(/^\s*/)?.[0].length ?? 0;
      if (langId === "ruby" && /^\s*end\b/.test(line) && indent <= baseIndent) {
        return i + 1;
      }
      if (indent <= baseIndent && i > startIdx) {
        return lastNonEmpty + 1;
      }
      lastNonEmpty = i;
    }
    return lastNonEmpty + 1;
  }

  let depth = 0;
  let seenBrace = false;
  for (let i = startIdx; i < Math.min(cleanLines.length, startIdx + 350); i++) {
    const line = cleanLines[i];
    for (const ch of line) {
      if (ch === "{") {
        depth++;
        seenBrace = true;
      } else if (ch === "}") {
        depth--;
        if (seenBrace && depth <= 0) {
          return i + 1;
        }
      }
    }
    if (!seenBrace && i > startIdx + 4) {
      return startIdx + 1;
    }
  }
  return Math.min(cleanLines.length, startIdx + 30);
}

interface PatternSpec {
  kind: SymbolKind;
  regex: RegExp;
  nameGroup: number;
  exportedCheck?: (line: string, match: RegExpMatchArray) => boolean;
}

function getPatternsForLanguage(langId: LanguageId): PatternSpec[] {
  switch (langId) {
    case "typescript":
    case "javascript":
      return [
        {
          kind: "class",
          regex: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*export\b/.test(l),
        },
        {
          kind: "interface",
          regex: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*export\b/.test(l),
        },
        {
          kind: "type",
          regex: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*export\b/.test(l),
        },
        {
          kind: "enum",
          regex: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*export\b/.test(l),
        },
        {
          kind: "function",
          regex: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*export\b/.test(l),
        },
        {
          kind: "function",
          regex: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*export\b/.test(l),
        },
        {
          kind: "method",
          regex: /^\s+(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|async\s+|override\s+)*([A-Za-z_$][\w$]*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (l) => !/^\s+private\b/.test(l),
        },
      ];
    case "python":
      return [
        {
          kind: "class",
          regex: /^\s*class\s+([A-Za-z_]\w*)\b/,
          nameGroup: 1,
          exportedCheck: (_, m) => !m[1].startsWith("_"),
        },
        {
          kind: "function",
          regex: /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (_, m) => !m[1].startsWith("_"),
        },
        {
          kind: "method",
          regex: /^\s+(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (_, m) => !m[1].startsWith("_"),
        },
      ];
    case "go":
      return [
        {
          kind: "struct",
          regex: /^\s*type\s+([A-Za-z_]\w*)\s+struct\b/,
          nameGroup: 1,
          exportedCheck: (_, m) => /^[A-Z]/.test(m[1]),
        },
        {
          kind: "interface",
          regex: /^\s*type\s+([A-Za-z_]\w*)\s+interface\b/,
          nameGroup: 1,
          exportedCheck: (_, m) => /^[A-Z]/.test(m[1]),
        },
        {
          kind: "method",
          regex: /^\s*func\s+\([^)]+\)\s+([A-Za-z_]\w*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (_, m) => /^[A-Z]/.test(m[1]),
        },
        {
          kind: "function",
          regex: /^\s*func\s+([A-Za-z_]\w*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (_, m) => /^[A-Z]/.test(m[1]),
        },
      ];
    case "rust":
      return [
        {
          kind: "struct",
          regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*pub\b/.test(l),
        },
        {
          kind: "enum",
          regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*pub\b/.test(l),
        },
        {
          kind: "trait",
          regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*pub\b/.test(l),
        },
        {
          kind: "function",
          regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /^\s*pub\b/.test(l),
        },
      ];
    case "java":
    case "kotlin":
    case "csharp":
      return [
        {
          kind: "class",
          regex: /^\s*(?:public|private|protected|internal|open|abstract|final|sealed|data|static|\s)*class\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /\bpublic\b/.test(l) || !/\bprivate\b/.test(l),
        },
        {
          kind: "interface",
          regex: /^\s*(?:public|private|protected|internal|\s)*interface\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /\bpublic\b/.test(l) || !/\bprivate\b/.test(l),
        },
        {
          kind: "enum",
          regex: /^\s*(?:public|private|protected|internal|\s)*enum\s+(?:class\s+)?([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l) => /\bpublic\b/.test(l) || !/\bprivate\b/.test(l),
        },
        {
          kind: "function",
          regex: /^\s*(?:public|private|protected|internal|static|final|virtual|override|async|suspend|fun|\s)+(?:[A-Za-z0-9_<>,?[\]]+\s+)?([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:\{|=>|:)/,
          nameGroup: 1,
          exportedCheck: (l) => /\bpublic\b/.test(l),
        },
      ];
    case "php":
      return [
        {
          kind: "class",
          regex: /^\s*(?:abstract\s+|final\s+|readonly\s+)*class\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
        {
          kind: "interface",
          regex: /^\s*interface\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
        {
          kind: "trait",
          regex: /^\s*trait\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
        {
          kind: "function",
          regex: /^\s*(?:public|private|protected|static|final|abstract|\s)*function\s+&?\s*([A-Za-z_]\w*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (l) => !/\bprivate\b/.test(l),
        },
      ];
    case "c":
    case "cpp":
      return [
        {
          kind: "class",
          regex: /^\s*(?:class|struct)\s+([A-Za-z_]\w*)\s*(?:[:{]|final)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
        {
          kind: "function",
          regex: /^\s*(?:static\s+|inline\s+|virtual\s+|constexpr\s+|extern\s+)*(?:[A-Za-z_][\w:*&<>,\s]*?)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:override\s*)?\{/,
          nameGroup: 1,
          exportedCheck: (l) => !/^\s*static\b/.test(l),
        },
      ];
    case "ruby":
      return [
        {
          kind: "class",
          regex: /^\s*(?:class|module)\s+([A-Z][\w:]*)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
        {
          kind: "function",
          regex: /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[!?=]?)/,
          nameGroup: 1,
          exportedCheck: (_, m) => !m[1].startsWith("_"),
        },
      ];
    case "swift":
    case "dart":
      return [
        {
          kind: "class",
          regex: /^\s*(?:public\s+|private\s+|internal\s+|final\s+|abstract\s+)*(?:class|struct|actor|protocol)\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: (l, m) => !/\bprivate\b/.test(l) && !m[1].startsWith("_"),
        },
        {
          kind: "function",
          regex: /^\s*(?:public\s+|private\s+|static\s+|override\s+)*(?:func|Future<[^>]+>|void|[A-Za-z_][\w<>?]*)\s+([A-Za-z_]\w*)\s*\(/,
          nameGroup: 1,
          exportedCheck: (l, m) => !/\bprivate\b/.test(l) && !m[1].startsWith("_"),
        },
      ];
    case "sql":
      return [
        {
          kind: "table",
          regex: /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.]+)/i,
          nameGroup: 1,
          exportedCheck: () => true,
        },
        {
          kind: "function",
          regex: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE|VIEW)\s+([`"\w.]+)/i,
          nameGroup: 1,
          exportedCheck: () => true,
        },
      ];
    case "graphql":
      return [
        {
          kind: "type",
          regex: /^\s*(?:type|input|interface|enum)\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
      ];
    case "prisma":
      return [
        {
          kind: "model",
          regex: /^\s*(?:model|enum)\s+([A-Za-z_]\w*)/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
      ];
    case "shell":
      return [
        {
          kind: "function",
          regex: /^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{/,
          nameGroup: 1,
          exportedCheck: () => true,
        },
      ];
  }
}

function extractImports(rawLines: string[], langId: LanguageId): string[] {
  const imports = new Set<string>();
  const rawJoined = rawLines.join("\n");

  if (langId === "php") {
    // Handle require / require_once / include / include_once with __DIR__ and dirname(__DIR__)
    const phpReqRe = /\b(?:require|require_once|include|include_once)\s*\(?\s*([^;\n)]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = phpReqRe.exec(rawJoined)) !== null) {
      const expr = m[1] ?? "";
      // Extract quoted relative path suffix
      const strMatch = expr.match(/["'](\/?[A-Za-z0-9_./-]+\.php)["']/i);
      if (strMatch?.[1]) {
        const upLevels = (expr.match(/dirname\s*\(/gi) ?? []).length;
        const relPath = strMatch[1].replace(/^\/+/, "");
        if (upLevels >= 2) {
          imports.add(`../../${relPath}`);
        } else if (upLevels === 1) {
          imports.add(`../${relPath}`);
        } else if (/\b__DIR__\b/.test(expr)) {
          imports.add(`./${relPath}`);
        } else {
          imports.add(relPath);
        }
      }
    }
    for (const line of rawLines) {
      const trimmed = line.trim();
      const useM = trimmed.match(/^use\s+([A-Za-z0-9_\\]+)/);
      if (useM?.[1]) imports.add(useM[1]);
    }
    return [...imports];
  }

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (langId === "typescript" || langId === "javascript") {
      const m1 = trimmed.match(/(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/);
      const m2 = trimmed.match(/require\(\s*["']([^"']+)["']\s*\)/);
      if (m1?.[1]) imports.add(m1[1]);
      if (m2?.[1]) imports.add(m2[1]);
    } else if (langId === "python") {
      const m1 = trimmed.match(/^from\s+([A-Za-z0-9_.]+)\s+import\b/);
      const m2 = trimmed.match(/^import\s+([A-Za-z0-9_.]+)/);
      if (m1?.[1]) imports.add(m1[1]);
      if (m2?.[1]) imports.add(m2[1]);
    } else if (langId === "go") {
      const m = trimmed.match(/^(?:import\s+)?"([^"]+)"$/);
      if (m?.[1]) imports.add(m[1]);
    } else if (langId === "rust") {
      const m = trimmed.match(/^use\s+([A-Za-z0-9_:]+)/);
      if (m?.[1]) imports.add(m[1]);
    } else if (langId === "java" || langId === "kotlin" || langId === "csharp") {
      const m = trimmed.match(/^(?:import|using)\s+(?:static\s+)?([A-Za-z0-9_.]+)/);
      if (m?.[1]) imports.add(m[1]);
    } else if (langId === "c" || langId === "cpp") {
      const m = trimmed.match(/^#include\s+[<"]([^>"]+)[>"]/);
      if (m?.[1]) imports.add(m[1]);
    } else if (langId === "ruby") {
      const m = trimmed.match(/^require(?:_relative)?\s+["']([^"']+)["']/);
      if (m?.[1]) imports.add(m[1]);
    } else if (langId === "dart") {
      const m = trimmed.match(/^import\s+["']([^"']+)["']/);
      if (m?.[1]) imports.add(m[1]);
    }
  }
  return [...imports];
}

function extractRoutes(rawLines: string[], file: string, lang: LanguageConfig): SymbolNode[] {
  const routes: SymbolNode[] = [];
  const routeRegexes: RegExp[] = [
    // Express / Fastify / Hono / Koa
    /\b(?:app|router|server)\.(get|post|put|patch|delete)\s*\(\s*["']([^"']+)["']/i,
    // FastAPI / Flask
    /@(?:app|router|bp)\.(get|post|put|patch|delete|route)\s*\(\s*["']([^"']+)["']/i,
    // NestJS / Spring
    /@(Get|Post|Put|Patch|Delete|RequestMapping|GetMapping|PostMapping)\s*\(\s*["']([^"']+)["']/i,
    // Laravel PHP
    /Route::(get|post|put|patch|delete)\s*\(\s*["']([^"']+)["']/i,
  ];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    for (const re of routeRegexes) {
      const m = line.match(re);
      if (m && m[1] && m[2]) {
        const method = m[1].toUpperCase().replace("MAPPING", "");
        const routePath = m[2];
        const name = `${method} ${routePath}`;
        routes.push({
          id: makeSymbolId(file, name, i + 1, "route"),
          name,
          kind: "route",
          language: lang.id,
          file: normalizePath(file),
          line: i + 1,
          endLine: i + 1,
          signature: line.trim().slice(0, 140),
          exported: true,
          isTest: false,
          structuralHash: computeStructuralHash(name),
          tokenKeywords: extractKeywords(name, routePath),
        });
      }
    }
  }
  return routes;
}

/**
 * For mixed PHP templates (.php containing HTML + CSS + inline JS + Alpine),
 * masks out HTML and <style> regions while preserving line numbers so
 * CSS functions like translateY()/rgba()/gradient() never pollute call graphs.
 */
function maskNonPhpRegions(source: string): { phpOnly: string; inlineJs: string } {
  const len = source.length;
  const phpChars = new Array<string>(len);
  const jsChars = new Array<string>(len);
  for (let i = 0; i < len; i++) {
    const nl = source[i] === "\n" ? "\n" : " ";
    phpChars[i] = nl;
    jsChars[i] = nl;
  }

  // Mask PHP blocks <?php ... ?> or <?= ... ?>
  const phpBlockRe = /<\?(?:php|=)?([\s\S]*?)(?:\?>|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = phpBlockRe.exec(source)) !== null) {
    const start = m.index + (m[0].length - (m[1]?.length ?? 0) - (m[0].endsWith("?>") ? 2 : 0));
    const end = start + (m[1]?.length ?? 0);
    for (let i = start; i < end; i++) {
      phpChars[i] = source[i];
    }
  }

  // Mask inline <script> ... </script> blocks (excluding external src scripts)
  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  while ((m = scriptRe.exec(source)) !== null) {
    const full = m[0];
    const body = m[1] ?? "";
    const openEnd = full.indexOf(">") + 1;
    const start = m.index + openEnd;
    const end = start + body.length;
    for (let i = start; i < end; i++) {
      // Skip PHP tags embedded inside JS
      if (phpChars[i] === " " || phpChars[i] === "\n") {
        jsChars[i] = source[i];
      }
    }
  }

  return {
    phpOnly: phpChars.join(""),
    inlineJs: jsChars.join(""),
  };
}

export function parseSourceFile(
  filePath: string,
  source: string,
  lang: LanguageConfig,
): ParseResult {
  const normFile = normalizePath(filePath);
  const rawLines = source.split(/\r?\n/);

  // For PHP files, isolate <?php ... ?> from HTML/CSS/JS so CSS functions don't become fake call edges
  const masked = lang.id === "php" ? maskNonPhpRegions(source) : null;
  const codeSource = masked ? masked.phpOnly : source;
  const codeLines = codeSource.split(/\r?\n/);
  const cleanSource = stripNoisePreserveLines(codeSource, lang);
  const cleanLines = cleanSource.split(/\n/);
  const fileIsTest = isTestFile(normFile, lang);

  const symbols: SymbolNode[] = [];
  const fileSymbolName = path.basename(normFile);
  symbols.push({
    id: makeSymbolId(normFile, fileSymbolName, 1, "file"),
    name: fileSymbolName,
    kind: "file",
    language: lang.id,
    file: normFile,
    line: 1,
    endLine: rawLines.length,
    signature: normFile,
    exported: true,
    isTest: fileIsTest,
    structuralHash: computeStructuralHash(cleanSource.slice(0, 4000)),
    tokenKeywords: extractKeywords(fileSymbolName, normFile),
  });

  // Auto-register plain PHP API endpoints (api/*.php, admin/api/*.php, etc.)
  if (lang.id === "php" && /(^|\/)api\/.*\.php$/i.test(normFile)) {
    const endpointPath = `/${normFile.replace(/^\/+/, "")}`;
    symbols.push({
      id: makeSymbolId(normFile, `ANY ${endpointPath}`, 1, "route"),
      name: `ANY ${endpointPath}`,
      kind: "route",
      language: lang.id,
      file: normFile,
      line: 1,
      endLine: rawLines.length,
      signature: endpointPath,
      exported: true,
      isTest: false,
      structuralHash: computeStructuralHash(endpointPath),
      tokenKeywords: extractKeywords(endpointPath, normFile),
    });
  }

  const patterns = getPatternsForLanguage(lang.id);
  const seenAtLine = new Set<string>();

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const cleanLine = cleanLines[i] ?? "";
    if (!cleanLine.trim()) continue;

    for (const spec of patterns) {
      const m = cleanLine.match(spec.regex);
      if (!m) continue;
      const name = (m[spec.nameGroup] ?? "").replace(/[`"]/g, "").trim();
      if (!name || STOP_CALLS.has(name.toLowerCase()) || name.length < 2) continue;
      // Avoid mistaking TS/JS method calls or control statements for method declarations
      if (
        spec.kind === "method" &&
        (lang.id === "typescript" || lang.id === "javascript")
      ) {
        if (/^\s*(?:if|for|while|switch|catch|return|await|throw|new|yield|else|case)\b/.test(cleanLine)) {
          continue;
        }
        // Look ahead up to 10 lines for opening '{' before a bare ';' statement terminator
        const lookahead = cleanLines.slice(i, Math.min(i + 10, cleanLines.length)).join(" ");
        const hasOpenBrace = lookahead.includes("{");
        const isModifierMethod = /^\s+(?:public|private|protected|static|readonly|async|override)\s+/.test(cleanLine);
        if (!hasOpenBrace || (!isModifierMethod && /^\s*[A-Za-z_$][\w$]*\s*\([^)]*\)\s*;/.test(cleanLine))) {
          continue;
        }
      }
      const key = `${i + 1}:${name}`;
      if (seenAtLine.has(key)) break;
      seenAtLine.add(key);

      const endLine = findBlockEndLine(cleanLines, i, lang.id);
      const body = rawLines.slice(i, endLine).join("\n");
      const exported = spec.exportedCheck ? spec.exportedCheck(rawLine, m) : true;
      const isComponent =
        (lang.id === "typescript" || lang.id === "javascript") &&
        /^[A-Z]/.test(name) &&
        /\.(tsx|jsx)$/i.test(normFile) &&
        (spec.kind === "function" || spec.kind === "class");

      const kind: SymbolKind = isComponent ? "component" : spec.kind;
      const signature = rawLine.trim().slice(0, 180);

      symbols.push({
        id: makeSymbolId(normFile, name, i + 1, kind),
        name,
        kind,
        language: lang.id,
        file: normFile,
        line: i + 1,
        endLine,
        signature,
        exported,
        isTest: fileIsTest || /^(test|it|spec)[A-Z_]/.test(name),
        structuralHash: computeStructuralHash(body),
        tokenKeywords: extractKeywords(name, signature),
      });
      break;
    }
  }

  // Extract HTTP/API routes
  const routes = extractRoutes(codeLines, normFile, lang);
  symbols.push(...routes);

  // Extract imports
  const imports = extractImports(codeLines, lang.id);

  // Extract intra-symbol call & inheritance relations
  const relations: RawRelation[] = [];
  const callRegex = /([->:.]{0,2})\s*\b([A-Za-z_][\w$]*)\s*\(/g;
  const coveredLines = new Uint8Array(cleanLines.length);

  const pushCallsFromLine = (sourceName: string, bodyLine: string, lineNumber: number, seenCalls: Set<string>) => {
    callRegex.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = callRegex.exec(bodyLine)) !== null) {
      const prefix = (cm[1] ?? "").trim();
      const callee = cm[2];
      if (!callee || callee === sourceName || STOP_CALLS.has(callee.toLowerCase())) continue;
      if (callee.length < 2) continue;

      // Avoid matching PHP object/static calls like $stmt->fetch() as global JS fetch()
      if (lang.id === "php" && (prefix === "->" || prefix === "::")) {
        if (callee.toLowerCase() === "fetch" || callee.toLowerCase() === "query" || callee.toLowerCase() === "exec") {
          continue;
        }
      }

      const key = `${prefix}${callee}`;
      if (seenCalls.has(key)) continue;
      seenCalls.add(key);

      relations.push({
        sourceName,
        sourceFile: normFile,
        targetName: callee,
        kind: (fileIsTest ? "tests" : "calls") satisfies EdgeKind,
        confidence: (prefix === "->" || prefix === "::" ? "inferred" : "inferred") satisfies Confidence,
        line: lineNumber,
      });
    }
  };

  for (const sym of symbols) {
    if (sym.kind === "file" || sym.kind === "route") continue;

    // Inheritance check on declaration line
    const declLine = cleanLines[sym.line - 1] ?? "";
    const inheritMatch = declLine.match(/\b(?:extends|implements)\s+([A-Za-z_][\w$,\s]*)/);
    if (inheritMatch?.[1]) {
      for (const base of inheritMatch[1].split(",")) {
        const cleanBase = base.trim().split(/\s+/)[0];
        if (cleanBase && cleanBase.length >= 2) {
          relations.push({
            sourceName: sym.name,
            sourceFile: normFile,
            targetName: cleanBase,
            kind: "inherits" satisfies EdgeKind,
            confidence: "exact" satisfies Confidence,
            line: sym.line,
          });
        }
      }
    }

    // Call extraction inside body
    const seenCalls = new Set<string>();
    for (let li = sym.line; li < Math.min(sym.endLine, cleanLines.length); li++) {
      coveredLines[li] = 1;
      pushCallsFromLine(sym.name, cleanLines[li], li + 1, seenCalls);
    }
    if (sym.line - 1 >= 0 && sym.line - 1 < coveredLines.length) {
      coveredLines[sym.line - 1] = 1;
    }
  }

  // Index procedural top-level calls (crucial for cron/*.php, api/*.php, action_handlers.php, scripts)
  const topSeenCalls = new Set<string>();
  for (let li = 0; li < cleanLines.length; li++) {
    if (coveredLines[li]) continue;
    const lineText = cleanLines[li];
    if (!lineText || !lineText.trim()) continue;
    pushCallsFromLine(fileSymbolName, lineText, li + 1, topSeenCalls);
  }

  const apiCalls: ParseResult["apiCalls"] = [];
  const dbQueries: ParseResult["dbQueries"] = [];

  // Extract API consumer calls (from raw source so inline <script> inside .php is captured)
  const apiCallRegexes: RegExp[] = [
    /\bfetch\s*\(\s*[`"']([^`"']*\/?api\/[^`"']*\.php[^`"']*|[`"']?\/api\/[^`"']*)[`"']/gi,
    /\bfetch\s*\(\s*[`"']([^`"']*\/api\/[^`"']*)[`"']/gi,
    /\b(?:axios|\$fetch|http|api)\.(get|post|put|patch|delete)\s*\(\s*[`"']([^`"']+)[`"']/gi,
    /\.ajax\s*\(\s*\{[^}]*\burl\s*:\s*[`"']([^`"']+)[`"']/gi,
  ];
  const prismaRegex = /\b(?:prisma|tx|db)\.([A-Za-z_]\w*)\.(findMany|findFirst|findUnique|create|createMany|update|updateMany|upsert|delete|deleteMany|count|aggregate)\s*\(/g;
  const sqlTableRegex = /\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?/gi;

  const findEnclosingSymbolName = (lineNum: number): string => {
    let best: SymbolNode | null = null;
    for (const s of symbols) {
      if (s.kind === "file") continue;
      if (s.line <= lineNum && lineNum <= s.endLine) {
        if (!best || s.line >= best.line) best = s;
      }
    }
    return best ? best.name : fileSymbolName;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const lineNum = i + 1;

    for (const re of apiCallRegexes) {
      re.lastIndex = 0;
      let am: RegExpExecArray | null;
      while ((am = re.exec(line)) !== null) {
        const hasMethod = am.length >= 3 && /^(get|post|put|patch|delete)$/i.test(am[1]);
        const method = hasMethod ? am[1].toUpperCase() : "ANY";
        const routePath = (hasMethod ? am[2] : am[1]).split("?")[0].trim();
        if (routePath && routePath.length >= 2) {
          apiCalls.push({
            method,
            path: routePath,
            sourceName: findEnclosingSymbolName(lineNum),
            line: lineNum,
          });
        }
      }
    }

    prismaRegex.lastIndex = 0;
    let pm: RegExpExecArray | null;
    while ((pm = prismaRegex.exec(line)) !== null) {
      dbQueries.push({
        table: pm[1],
        op: pm[2],
        sourceName: findEnclosingSymbolName(lineNum),
        line: lineNum,
      });
    }

    const codeLineForSql = codeLines[i] ?? "";
    if (/\b(SELECT|INSERT|UPDATE|DELETE|JOIN)\b/i.test(codeLineForSql)) {
      sqlTableRegex.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = sqlTableRegex.exec(codeLineForSql)) !== null) {
        const table = (sm[1] || "").replace(/[`"']/g, "");
        if (
          table &&
          table.length >= 2 &&
          !/^(select|where|values|set|from|null|true|false|dual|table|only|as|on|and|or|not|inner|left|right|outer|cross|group|order|having|limit|offset|union|case|when|then|else|end|this|self|stdclass|exception)$/i.test(
            table,
          )
        ) {
          dbQueries.push({
            table,
            op: "SQL",
            sourceName: findEnclosingSymbolName(lineNum),
            line: lineNum,
          });
        }
      }
    }
  }

  return { symbols, imports, relations, apiCalls, dbQueries };
}
