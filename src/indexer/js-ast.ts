import path from "node:path";
import * as acorn from "acorn";
import type { LanguageConfig } from "./languages.js";
import { isTestFile } from "./languages.js";
import { computeStructuralHash, type ParseResult } from "./parser.js";
import type { Confidence, EdgeKind, RawRelation, SymbolKind, SymbolNode } from "./types.js";

const JS_STOP_CALLS = new Set([
  "require", "console", "log", "warn", "error", "info", "debug", "parseInt", "parseFloat",
  "isNaN", "isFinite", "setTimeout", "setInterval", "clearTimeout", "clearInterval",
  "Promise", "resolve", "reject", "all", "allSettled", "then", "catch", "finally",
  "JSON", "parse", "stringify", "Object", "keys", "values", "entries", "assign",
  "Array", "isArray", "from", "map", "filter", "reduce", "forEach", "find", "findIndex",
  "some", "every", "includes", "indexOf", "slice", "splice", "push", "pop", "shift",
  "unshift", "join", "split", "replace", "replaceAll", "match", "test", "trim",
  "toLowerCase", "toUpperCase", "startsWith", "endsWith", "substring", "charAt",
  "Math", "floor", "ceil", "round", "abs", "min", "max", "random", "Date", "now",
  "addEventListener", "removeEventListener", "querySelector", "querySelectorAll",
  "getElementById", "createElement", "appendChild", "preventDefault", "stopPropagation",
  "encodeURIComponent", "decodeURIComponent", "alert", "confirm", "prompt",
  "getAttribute", "setAttribute", "classList", "toggle", "add", "remove", "contains",
]);

interface AcornNode {
  type: string;
  start: number;
  end: number;
  loc?: { start: { line: number }; end: { line: number } };
  [key: string]: unknown;
}

function getProp(node: AcornNode | null | undefined, key: string): unknown {
  return node && typeof node === "object" ? node[key] : undefined;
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

function parseWithAcorn(source: string): AcornNode | null {
  const attempts: acorn.Options[] = [
    { ecmaVersion: "latest", sourceType: "module", locations: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true },
    { ecmaVersion: "latest", sourceType: "script", locations: true, allowReturnOutsideFunction: true },
  ];
  for (const opts of attempts) {
    try {
      return acorn.parse(source, opts) as unknown as AcornNode;
    } catch {
      // try next mode
    }
  }
  return null;
}

function walkNode(node: unknown, fn: (n: AcornNode) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkNode(item, fn);
    return;
  }
  const n = node as AcornNode;
  if (typeof n.type === "string") {
    fn(n);
    for (const key of Object.keys(n)) {
      if (key === "loc" || key === "start" || key === "end") continue;
      const val = n[key];
      if (val && typeof val === "object") {
        walkNode(val, fn);
      }
    }
  }
}

function getStringLiteral(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const n = node as AcornNode;
  if (n.type === "Literal" && typeof n.value === "string") return n.value;
  if (n.type === "TemplateLiteral") {
    const quasis = getProp(n, "quasis") as Array<{ value?: { raw?: string } }> | undefined;
    if (quasis && quasis.length > 0 && typeof quasis[0]?.value?.raw === "string") {
      return quasis[0].value.raw;
    }
  }
  return null;
}

/**
 * Parses JavaScript / Node.js files using the real Acorn AST parser.
 * Returns null if syntax cannot be parsed (e.g. JSX/TS-specific syntax),
 * so the caller can seamlessly fall back.
 */
export function parseJsWithAcorn(
  filePath: string,
  source: string,
  lang: LanguageConfig,
): ParseResult | null {
  const ast = parseWithAcorn(source);
  if (!ast) return null;

  const normFile = filePath.replace(/\\/g, "/");
  const rawLines = source.split(/\r?\n/);
  const fileIsTest = isTestFile(normFile, lang);
  const fileSymbolName = path.basename(normFile);

  const symbols: SymbolNode[] = [
    {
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
      structuralHash: computeStructuralHash(source.slice(0, 4000)),
      tokenKeywords: extractKeywords(fileSymbolName, normFile),
    },
  ];

  const imports = new Set<string>();
  const relations: RawRelation[] = [];
  const apiCalls: ParseResult["apiCalls"] = [];
  const dbQueries: ParseResult["dbQueries"] = [];

  const getLineText = (lineNum: number): string => (rawLines[lineNum - 1] ?? "").trim().slice(0, 180);

  const recordSymbol = (
    name: string,
    kind: SymbolKind,
    node: AcornNode,
    exported: boolean,
    parentName?: string,
  ) => {
    const startLine = node.loc?.start.line ?? 1;
    const endLine = node.loc?.end.line ?? startLine;
    const body = rawLines.slice(startLine - 1, endLine).join("\n");
    symbols.push({
      id: makeSymbolId(normFile, name, startLine, kind),
      name,
      kind,
      language: lang.id,
      file: normFile,
      line: startLine,
      endLine,
      signature: getLineText(startLine),
      exported,
      isTest: fileIsTest || /^(test|it|spec)[A-Z_]/.test(name),
      structuralHash: computeStructuralHash(body),
      tokenKeywords: extractKeywords(name, getLineText(startLine)),
      parentName,
    });
  };

  const exportedNames = new Set<string>();
  const bodyNodes = (getProp(ast, "body") as AcornNode[] | undefined) ?? [];

  // Pass 1: collect exports and imports
  for (const stmt of bodyNodes) {
    if (stmt.type === "ImportDeclaration") {
      const src = getStringLiteral(getProp(stmt, "source"));
      if (src) imports.add(src);
    } else if (stmt.type === "ExportNamedDeclaration") {
      const src = getStringLiteral(getProp(stmt, "source"));
      if (src) imports.add(src);
      const decl = getProp(stmt, "declaration") as AcornNode | undefined;
      if (decl) {
        const id = getProp(decl, "id") as AcornNode | undefined;
        if (id && typeof id.name === "string") exportedNames.add(id.name);
        if (decl.type === "VariableDeclaration") {
          const decls = (getProp(decl, "declarations") as AcornNode[] | undefined) ?? [];
          for (const d of decls) {
            const did = getProp(d, "id") as AcornNode | undefined;
            if (did && typeof did.name === "string") exportedNames.add(did.name);
          }
        }
      }
      const specs = (getProp(stmt, "specifiers") as AcornNode[] | undefined) ?? [];
      for (const s of specs) {
        const loc = getProp(s, "local") as AcornNode | undefined;
        if (loc && typeof loc.name === "string") exportedNames.add(loc.name);
      }
    } else if (stmt.type === "ExportDefaultDeclaration") {
      const decl = getProp(stmt, "declaration") as AcornNode | undefined;
      const id = getProp(decl, "id") as AcornNode | undefined;
      if (id && typeof id.name === "string") exportedNames.add(id.name);
    }
  }

  // Pass 2: scoped AST walk to capture declarations, local var types, and exact call relations
  function visit(
    node: unknown,
    scopeSym: string,
    currentClass: string | undefined,
    localTypes: Map<string, string>,
  ): void {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, scopeSym, currentClass, localTypes);
      return;
    }
    const n = node as AcornNode;
    if (typeof n.type !== "string") return;

    if (n.type === "ClassDeclaration") {
      const id = getProp(n, "id") as AcornNode | undefined;
      const className = typeof id?.name === "string" ? id.name : undefined;
      if (className) {
        recordSymbol(className, "class", n, exportedNames.has(className) || bodyNodes.includes(n));
        const superClass = getProp(n, "superClass") as AcornNode | undefined;
        if (superClass && typeof superClass.name === "string") {
          relations.push({
            sourceName: className,
            sourceFile: normFile,
            targetName: superClass.name,
            kind: "inherits",
            confidence: "exact",
            line: n.loc?.start.line ?? 1,
          });
        }
      }
      const classBody = getProp(n, "body");
      visit(classBody, className ?? scopeSym, className, new Map());
      return;
    }

    if (n.type === "MethodDefinition") {
      const key = getProp(n, "key") as AcornNode | undefined;
      const methodName = typeof key?.name === "string" ? key.name : undefined;
      if (methodName && methodName !== "constructor") {
        recordSymbol(methodName, "method", n, true, currentClass);
      }
      const val = getProp(n, "value");
      visit(val, methodName ?? scopeSym, currentClass, new Map());
      return;
    }

    if (n.type === "FunctionDeclaration") {
      const id = getProp(n, "id") as AcornNode | undefined;
      const fnName = typeof id?.name === "string" ? id.name : undefined;
      if (fnName) {
        recordSymbol(fnName, "function", n, exportedNames.has(fnName) || true, currentClass);
      }
      visit(getProp(n, "body"), fnName ?? scopeSym, currentClass, new Map());
      return;
    }

    if (n.type === "VariableDeclarator") {
      const id = getProp(n, "id") as AcornNode | undefined;
      const init = getProp(n, "init") as AcornNode | undefined;
      const varName = typeof id?.name === "string" ? id.name : undefined;

      // Local type inference: const svc = new UserService()
      if (varName && init?.type === "NewExpression") {
        const callee = getProp(init, "callee") as AcornNode | undefined;
        if (callee && typeof callee.name === "string") {
          localTypes.set(varName, callee.name);
        }
      }

      if (
        varName &&
        init &&
        (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression")
      ) {
        recordSymbol(varName, "function", n, exportedNames.has(varName) || true, currentClass);
        visit(getProp(init, "body"), varName, currentClass, new Map());
        return;
      }
    }

    if (n.type === "CallExpression") {
      const callee = getProp(n, "callee") as AcornNode | undefined;
      const callArgs = (getProp(n, "arguments") as AcornNode[] | undefined) ?? [];
      const lineNum = n.loc?.start.line ?? 1;

      if (callee?.type === "Identifier" && typeof callee.name === "string") {
        const name = callee.name;
        if (name === "require" && callArgs[0]) {
          const spec = getStringLiteral(callArgs[0]);
          if (spec) imports.add(spec);
        } else if (name === "fetch" && callArgs[0]) {
          const url = getStringLiteral(callArgs[0]);
          if (url && url.includes("api")) {
            apiCalls.push({
              method: "ANY",
              path: url.split("?")[0].trim(),
              sourceName: scopeSym,
              line: lineNum,
            });
          }
        } else if (!JS_STOP_CALLS.has(name) && name.length >= 2) {
          relations.push({
            sourceName: scopeSym,
            sourceFile: normFile,
            targetName: name,
            kind: (fileIsTest ? "tests" : "calls") satisfies EdgeKind,
            confidence: "inferred" satisfies Confidence,
            line: lineNum,
          });
        }
      } else if (callee?.type === "MemberExpression") {
        const obj = getProp(callee, "object") as AcornNode | undefined;
        const prop = getProp(callee, "property") as AcornNode | undefined;
        const propName = typeof prop?.name === "string" ? prop.name : undefined;
        const objName =
          obj?.type === "ThisExpression"
            ? currentClass
            : typeof obj?.name === "string"
              ? obj.name
              : undefined;

        // Express/Fastify routes: app.get('/api/...', handler)
        if (
          propName &&
          /^(get|post|put|patch|delete)$/i.test(propName) &&
          objName &&
          /^(app|router|server)$/i.test(objName) &&
          callArgs[0]
        ) {
          const routePath = getStringLiteral(callArgs[0]);
          if (routePath) {
            const name = `${propName.toUpperCase()} ${routePath}`;
            symbols.push({
              id: makeSymbolId(normFile, name, lineNum, "route"),
              name,
              kind: "route",
              language: lang.id,
              file: normFile,
              line: lineNum,
              endLine: lineNum,
              signature: getLineText(lineNum),
              exported: true,
              isTest: false,
              structuralHash: computeStructuralHash(name),
              tokenKeywords: extractKeywords(name, routePath),
            });
          }
        }

        // axios.get('/api/...') / $fetch / http
        if (
          propName &&
          /^(get|post|put|patch|delete)$/i.test(propName) &&
          objName &&
          /^(axios|\$fetch|http|api)$/i.test(objName) &&
          callArgs[0]
        ) {
          const url = getStringLiteral(callArgs[0]);
          if (url) {
            apiCalls.push({
              method: propName.toUpperCase(),
              path: url.split("?")[0].trim(),
              sourceName: scopeSym,
              line: lineNum,
            });
          }
        }

        if (propName && !JS_STOP_CALLS.has(propName) && propName.length >= 2) {
          const resolvedOwner =
            obj?.type === "ThisExpression"
              ? currentClass
              : objName && localTypes.has(objName)
                ? localTypes.get(objName)
                : undefined;

          relations.push({
            sourceName: scopeSym,
            sourceFile: normFile,
            targetName: propName,
            kind: (fileIsTest ? "tests" : "calls") satisfies EdgeKind,
            confidence: (resolvedOwner ? "exact" : "inferred") satisfies Confidence,
            line: lineNum,
            targetOwner: resolvedOwner,
          });
        }
      }
    }

    for (const key of Object.keys(n)) {
      if (key === "loc" || key === "start" || key === "end") continue;
      const val = n[key];
      if (val && typeof val === "object") {
        visit(val, scopeSym, currentClass, localTypes);
      }
    }
  }

  visit(ast, fileSymbolName, undefined, new Map());

  // Also capture top-level SQL/DB queries via targeted scan on string literals
  walkNode(ast, (n) => {
    if (n.type === "Literal" && typeof n.value === "string") {
      const s = n.value;
      if (/\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/i.test(s)) {
        const re = /\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?/gi;
        let sm: RegExpExecArray | null;
        while ((sm = re.exec(s)) !== null) {
          const tbl = sm[1];
          if (tbl && tbl.length >= 2 && !/^(select|where|values|set|from|null|true|false)$/i.test(tbl)) {
            dbQueries.push({
              table: tbl,
              op: "SQL",
              sourceName: fileSymbolName,
              line: n.loc?.start.line ?? 1,
            });
          }
        }
      }
    }
  });

  return { symbols, imports: [...imports], relations, apiCalls, dbQueries };
}
