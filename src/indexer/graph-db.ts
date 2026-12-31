import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  detectLanguage,
  IGNORED_DIRS,
  MAX_FILE_SIZE_BYTES,
} from "./languages.js";
import { parseSourceFile, type ParseResult } from "./parser.js";
import { parseJsWithAcorn } from "./js-ast.js";
import { parseTsWithCompilerApi } from "./ts-ast.js";
import { parsePhpFilesBatch } from "./php-ast.js";
import { parsePythonFilesBatch } from "./py-ast.js";
import type {
  ActivityStatus,
  Confidence,
  EdgeKind,
  LiveEvent,
  SymbolKind,
  SymbolNode,
  WorkspaceStats,
} from "./types.js";

export interface IndexedEdgeView {
  sourceId: string;
  targetId: string;
  kind: EdgeKind;
  confidence: Confidence;
  line: number;
  sourceName?: string;
  targetName?: string;
  sourceFile?: string;
  targetFile?: string;
}

export class CodeGraphDB {
  private db: DatabaseSync;
  public readonly workspace: string;
  public readonly dbPath: string;

  constructor(workspace: string, dataDir?: string) {
    this.workspace = path.resolve(workspace);
    const baseDir = dataDir
      ? path.resolve(dataDir)
      : path.join(this.workspace, ".codegraph");
    fs.mkdirSync(baseDir, { recursive: true });
    const wsHash = crypto
      .createHash("sha256")
      .update(this.workspace.toLowerCase())
      .digest("hex")
      .slice(0, 12);
    this.dbPath = dataDir
      ? path.join(baseDir, `graph-${wsHash}.sqlite`)
      : path.join(baseDir, "graph.sqlite");

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS files (
        path TEXT PRIMARY KEY,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        language TEXT NOT NULL,
        hash TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS symbols (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        language TEXT NOT NULL,
        file TEXT NOT NULL,
        line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        signature TEXT NOT NULL,
        exported INTEGER NOT NULL DEFAULT 1,
        is_test INTEGER NOT NULL DEFAULT 0,
        structural_hash TEXT NOT NULL,
        token_keywords TEXT NOT NULL,
        parent_name TEXT,
        status TEXT NOT NULL DEFAULT 'idle'
      );

      CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);
      CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file);
      CREATE INDEX IF NOT EXISTS idx_symbols_hash ON symbols(structural_hash);

      CREATE VIRTUAL TABLE IF NOT EXISTS symbols_fts USING fts5(
        id UNINDEXED,
        name,
        signature,
        file,
        token_keywords
      );

      CREATE TABLE IF NOT EXISTS edges (
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        confidence TEXT NOT NULL,
        line INTEGER NOT NULL,
        PRIMARY KEY (source_id, target_id, kind)
      );

      CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_id);
      CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id);

      CREATE TABLE IF NOT EXISTS raw_relations (
        source_file TEXT NOT NULL,
        source_name TEXT NOT NULL,
        target_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        confidence TEXT NOT NULL,
        line INTEGER NOT NULL,
        target_owner TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_raw_rel_file ON raw_relations(source_file);
      CREATE INDEX IF NOT EXISTS idx_raw_rel_target ON raw_relations(target_name);

      CREATE TABLE IF NOT EXISTS raw_imports (
        source_file TEXT NOT NULL,
        specifier TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_raw_imp_file ON raw_imports(source_file);

      CREATE TABLE IF NOT EXISTS raw_api_calls (
        source_file TEXT NOT NULL,
        source_name TEXT NOT NULL,
        method TEXT NOT NULL,
        route_path TEXT NOT NULL,
        line INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_raw_api_file ON raw_api_calls(source_file);

      CREATE TABLE IF NOT EXISTS raw_db_queries (
        source_file TEXT NOT NULL,
        source_name TEXT NOT NULL,
        table_name TEXT NOT NULL,
        op TEXT NOT NULL,
        line INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_raw_db_file ON raw_db_queries(source_file);

      CREATE TABLE IF NOT EXISTS live_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        action TEXT NOT NULL,
        symbol_id TEXT,
        file TEXT,
        label TEXT NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_explanations (
        symbol_id TEXT NOT NULL,
        structural_hash TEXT NOT NULL,
        lang TEXT NOT NULL,
        provider TEXT NOT NULL,
        explanation TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (symbol_id, structural_hash, lang)
      );

      CREATE TABLE IF NOT EXISTS dynamic_refs (
        file TEXT NOT NULL,
        line INTEGER NOT NULL,
        pattern TEXT NOT NULL,
        snippet TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_dyn_file ON dynamic_refs(file);
    `);

    // Safe schema migration for existing SQLite databases
    try { this.db.exec("ALTER TABLE symbols ADD COLUMN parent_name TEXT;"); } catch {}
    try { this.db.exec("ALTER TABLE raw_relations ADD COLUMN target_owner TEXT;"); } catch {}
  }

  private walkFiles(dir: string, acc: string[] = []): string[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return acc;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) {
          if (entry.name !== ".github") continue;
        }
        this.walkFiles(path.join(dir, entry.name), acc);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        // Skip minified/bundled vendor artifacts so health & symbol reports stay noise-free
        if (lower.endsWith(".min.js") || lower.endsWith(".min.mjs") || lower.endsWith(".bundle.js")) {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (detectLanguage(full)) {
          acc.push(full);
        }
      }
    }
    return acc;
  }

  private toRel(absPath: string): string {
    return path.relative(this.workspace, absPath).replace(/\\/g, "/");
  }

  public indexWorkspace(force = false): {
    indexedFiles: number;
    skippedFiles: number;
    removedFiles: number;
    stats: WorkspaceStats;
    durationMs: number;
  } {
    const start = Date.now();
    const absFiles = this.walkFiles(this.workspace);
    const currentSet = new Set<string>();

    const existingRows = this.db
      .prepare("SELECT path, mtime_ms, size, hash FROM files")
      .all() as Array<{ path: string; mtime_ms: number; size: number; hash: string }>;
    const existing = new Map(existingRows.map((r) => [r.path, r]));

    const delFileSymbols = this.db.prepare("DELETE FROM symbols WHERE file = ?");
    const delFileFts = this.db.prepare("DELETE FROM symbols_fts WHERE file = ?");
    const delFileRawRel = this.db.prepare("DELETE FROM raw_relations WHERE source_file = ?");
    const delFileRawImp = this.db.prepare("DELETE FROM raw_imports WHERE source_file = ?");
    const delFileRawApi = this.db.prepare("DELETE FROM raw_api_calls WHERE source_file = ?");
    const delFileRawDb = this.db.prepare("DELETE FROM raw_db_queries WHERE source_file = ?");
    const delFileRow = this.db.prepare("DELETE FROM files WHERE path = ?");

    const insFile = this.db.prepare(
      "INSERT OR REPLACE INTO files (path, mtime_ms, size, language, hash) VALUES (?, ?, ?, ?, ?)",
    );
    const insSym = this.db.prepare(`
      INSERT OR REPLACE INTO symbols
      (id, name, kind, language, file, line, end_line, signature, exported, is_test, structural_hash, token_keywords, parent_name, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle')
    `);
    const insFts = this.db.prepare(
      "INSERT INTO symbols_fts (id, name, signature, file, token_keywords) VALUES (?, ?, ?, ?, ?)",
    );
    const insRawRel = this.db.prepare(
      "INSERT INTO raw_relations (source_file, source_name, target_name, kind, confidence, line, target_owner) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const insRawImp = this.db.prepare(
      "INSERT INTO raw_imports (source_file, specifier) VALUES (?, ?)",
    );
    const insRawApi = this.db.prepare(
      "INSERT INTO raw_api_calls (source_file, source_name, method, route_path, line) VALUES (?, ?, ?, ?, ?)",
    );
    const insRawDb = this.db.prepare(
      "INSERT INTO raw_db_queries (source_file, source_name, table_name, op, line) VALUES (?, ?, ?, ?, ?)",
    );
    const delFileDyn = this.db.prepare("DELETE FROM dynamic_refs WHERE file = ?");
    const insDyn = this.db.prepare(
      "INSERT INTO dynamic_refs (file, line, pattern, snippet) VALUES (?, ?, ?, ?)",
    );

    let indexedFiles = 0;
    let skippedFiles = 0;
    let removedFiles = 0;

    // Collect files needing re-index so PHP files can be batch-tokenized in one fast Zend Engine call
    const toProcess: Array<{
      absPath: string;
      rel: string;
      stat: fs.Stats;
      lang: NonNullable<ReturnType<typeof detectLanguage>>;
      content: string;
      fileHash: string;
    }> = [];

    for (const absPath of absFiles) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absPath);
      } catch {
        continue;
      }
      if (stat.size > MAX_FILE_SIZE_BYTES) {
        skippedFiles++;
        continue;
      }
      const rel = this.toRel(absPath);
      currentSet.add(rel);

      const prev = existing.get(rel);
      if (!force && prev && prev.mtime_ms === stat.mtimeMs && prev.size === stat.size) {
        skippedFiles++;
        continue;
      }

      const lang = detectLanguage(absPath);
      if (!lang) continue;

      let content: string;
      try {
        content = fs.readFileSync(absPath, "utf8");
      } catch {
        skippedFiles++;
        continue;
      }

      const fileHash = crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
      if (!force && prev && prev.hash === fileHash) {
        insFile.run(rel, stat.mtimeMs, stat.size, lang.id, fileHash);
        skippedFiles++;
        continue;
      }

      toProcess.push({ absPath, rel, stat, lang, content, fileHash });
    }

    // Batch-parse all PHP and Python files using native tokenizers/ASTs
    const phpEntries = toProcess
      .filter((e) => e.lang.id === "php")
      .map((e) => ({ absPath: e.absPath, relPath: e.rel, content: e.content, lang: e.lang }));
    const phpParsedMap = parsePhpFilesBatch(phpEntries);

    const pyEntries = toProcess
      .filter((e) => e.lang.id === "python")
      .map((e) => ({ absPath: e.absPath, relPath: e.rel, content: e.content, lang: e.lang }));
    const pyParsedMap = parsePythonFilesBatch(pyEntries);

    this.db.exec("BEGIN;");
    try {
      for (const item of toProcess) {
        const { absPath, rel, stat, lang, content, fileHash } = item;

        delFileSymbols.run(rel);
        delFileFts.run(rel);
        delFileRawRel.run(rel);
        delFileRawImp.run(rel);
        delFileRawApi.run(rel);
        delFileRawDb.run(rel);

        let parsed: ParseResult;
        if (lang.id === "php" && phpParsedMap.has(absPath)) {
          parsed = phpParsedMap.get(absPath)!;
        } else if (lang.id === "python" && pyParsedMap.has(absPath)) {
          parsed = pyParsedMap.get(absPath)!;
        } else if (lang.id === "typescript") {
          parsed = parseTsWithCompilerApi(rel, content, lang);
        } else if (lang.id === "javascript") {
          parsed = rel.endsWith(".jsx")
            ? parseTsWithCompilerApi(rel, content, lang)
            : (parseJsWithAcorn(rel, content, lang) ?? parseTsWithCompilerApi(rel, content, lang));
        } else {
          parsed = parseSourceFile(rel, content, lang);
        }

        insFile.run(rel, stat.mtimeMs, stat.size, lang.id, fileHash);

        for (const sym of parsed.symbols) {
          insSym.run(
            sym.id,
            sym.name,
            sym.kind,
            sym.language,
            sym.file,
            sym.line,
            sym.endLine,
            sym.signature,
            sym.exported ? 1 : 0,
            sym.isTest ? 1 : 0,
            sym.structuralHash,
            sym.tokenKeywords,
            sym.parentName ?? null,
          );
          insFts.run(sym.id, sym.name, sym.signature, sym.file, sym.tokenKeywords);
        }

        for (const imp of parsed.imports) {
          insRawImp.run(rel, imp);
        }
        for (const reln of parsed.relations) {
          insRawRel.run(
            reln.sourceFile,
            reln.sourceName,
            reln.targetName,
            reln.kind,
            reln.confidence,
            reln.line,
            reln.targetOwner ?? null,
          );
        }
        for (const api of parsed.apiCalls) {
          insRawApi.run(rel, api.sourceName, api.method, api.path, api.line);
        }
        for (const q of parsed.dbQueries) {
          insRawDb.run(rel, q.sourceName, q.table, q.op, q.line);
        }

        // Detect dynamic runtime calls that no static AST can resolve 100%
        delFileDyn.run(rel);
        const dynLines = content.split(/\r?\n/);
        for (let di = 0; di < dynLines.length; di++) {
          const dline = dynLines[di];
          let pat = "";
          if (lang.id === "php") {
            if (/\bcall_user_func(_array)?\s*\(/.test(dline)) pat = "call_user_func";
            else if (/\$\w+\s*\(\s*[^)]*\)/.test(dline) && !/=\s*function\s*\(/.test(dline)) pat = "dynamic_fn_call";
            else if (/\beval\s*\(/.test(dline)) pat = "eval";
          } else if (lang.id === "javascript" || lang.id === "typescript") {
            if (/\bwindow\s*\[[^\]]+\]\s*\(/.test(dline)) pat = "window[action]()";
            else if (/\beval\s*\(/.test(dline)) pat = "eval";
          } else if (lang.id === "python") {
            if (/\bgetattr\s*\([^,]+,\s*[^"')]+\)/.test(dline)) pat = "dynamic_getattr";
            else if (/\beval\s*\(/.test(dline)) pat = "eval";
          }
          if (pat) {
            insDyn.run(rel, di + 1, pat, dline.trim().slice(0, 120));
          }
        }
        indexedFiles++;
      }

      for (const oldPath of existing.keys()) {
        if (!currentSet.has(oldPath)) {
          delFileSymbols.run(oldPath);
          delFileFts.run(oldPath);
          delFileRawRel.run(oldPath);
          delFileRawImp.run(oldPath);
          delFileRawApi.run(oldPath);
          delFileRawDb.run(oldPath);
          delFileRow.run(oldPath);
          removedFiles++;
        }
      }

      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }

    if (indexedFiles > 0 || removedFiles > 0 || force) {
      this.resolveEdges();
    }

    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_indexed_at', ?)")
      .run(String(Date.now()));

    this.recordEvent({
      action: "index",
      label: `Indexed ${indexedFiles} files (${removedFiles} removed)`,
      status: "verified",
    });

    return {
      indexedFiles,
      skippedFiles,
      removedFiles,
      stats: this.getStats(),
      durationMs: Date.now() - start,
    };
  }

  private resolveEdges(): void {
    const allSymbols = this.db
      .prepare("SELECT id, name, kind, file, language, exported, parent_name as parentName FROM symbols")
      .all() as Array<{
      id: string;
      name: string;
      kind: string;
      file: string;
      language: string;
      exported: number;
      parentName: string | null;
    }>;

    const byName = new Map<
      string,
      Array<{
        id: string;
        file: string;
        language: string;
        exported: number;
        kind: string;
        parentName: string | null;
      }>
    >();
    const byOwnerAndName = new Map<string, string>();
    const fileNodes = new Map<string, string>();
    const fileLang = new Map<string, string>();
    const symLangById = new Map<string, string>();
    const byFileAndName = new Map<string, string>();

    for (const s of allSymbols) {
      symLangById.set(s.id, s.language);
      if (s.kind === "file") {
        fileNodes.set(s.file, s.id);
        fileLang.set(s.file, s.language);
        byFileAndName.set(`${s.file}::${s.name}`, s.id);
        continue;
      }
      byFileAndName.set(`${s.file}::${s.name}`, s.id);
      if (s.parentName) {
        byOwnerAndName.set(`${s.parentName.toLowerCase()}::${s.name.toLowerCase()}`, s.id);
      }
      const list = byName.get(s.name) ?? [];
      list.push(s);
      byName.set(s.name, list);
    }

    const rawRels = this.db
      .prepare("SELECT source_file, source_name, target_name, kind, confidence, line, target_owner as targetOwner FROM raw_relations")
      .all() as Array<{
      source_file: string;
      source_name: string;
      target_name: string;
      kind: EdgeKind;
      confidence: Confidence;
      line: number;
      targetOwner: string | null;
    }>;

    const rawImps = this.db
      .prepare("SELECT source_file, specifier FROM raw_imports")
      .all() as Array<{ source_file: string; specifier: string }>;

    const insEdge = this.db.prepare(
      "INSERT OR REPLACE INTO edges (source_id, target_id, kind, confidence, line) VALUES (?, ?, ?, ?, ?)",
    );

    const isCompatibleLang = (a: string, b: string): boolean => {
      if (a === b) return true;
      // TS and JS share the same runtime
      const jsFamily = a === "typescript" || a === "javascript";
      const otherJsFamily = b === "typescript" || b === "javascript";
      return jsFamily && otherJsFamily;
    };

    const importedFilesBySource = new Map<string, Set<string>>();

    this.db.exec("BEGIN;");
    try {
      this.db.exec("DELETE FROM edges;");
      this.db.exec("DELETE FROM symbols WHERE id LIKE 'db::table:%';");

      // File import / require_once edges
      const allFilePaths = [...fileNodes.keys()];
      for (const imp of rawImps) {
        const srcId = fileNodes.get(imp.source_file);
        const srcLang = fileLang.get(imp.source_file) ?? "";
        if (!srcId) continue;

        let targetFile: string | undefined;
        const specNorm = imp.specifier.replace(/\\/g, "/");
        if (specNorm.startsWith(".") || specNorm.endsWith(".php")) {
          const dir = path.posix.dirname(imp.source_file);
          const resolvedBase = path.posix.normalize(
            specNorm.startsWith(".") ? path.posix.join(dir, specNorm) : specNorm,
          );
          const candidates = [
            resolvedBase,
            resolvedBase.replace(/\.(js|jsx|mjs|cjs)$/i, ".ts"),
            resolvedBase.replace(/\.(js|jsx|mjs|cjs)$/i, ".tsx"),
            `${resolvedBase}.ts`,
            `${resolvedBase}.tsx`,
            `${resolvedBase}.js`,
            `${resolvedBase}.jsx`,
            `${resolvedBase}.py`,
            `${resolvedBase}.go`,
            `${resolvedBase}.rs`,
            `${resolvedBase}.php`,
            `${resolvedBase}/index.ts`,
            `${resolvedBase}/index.tsx`,
            `${resolvedBase}/index.js`,
            `${resolvedBase}/index.php`,
          ];
          targetFile = candidates.find((c) => fileNodes.has(c));
          // Fallback: match relative suffix for PHP includes
          if (!targetFile && srcLang === "php" && specNorm.endsWith(".php")) {
            const cleanSuffix = specNorm.replace(/^(\.\.\/|\.\/)+/, "");
            targetFile = allFilePaths.find(
              (f) => f !== imp.source_file && (f === cleanSuffix || f.endsWith(`/${cleanSuffix}`)),
            );
          }
        } else {
          const tail = specNorm.split("/").pop()?.replace(/\.[^.]+$/, "");
          if (tail && tail.length >= 2) {
            targetFile = allFilePaths.find((f) => {
              const tLang = fileLang.get(f) ?? "";
              if (!isCompatibleLang(srcLang, tLang)) return false;
              const base = path.posix.basename(f).replace(/\.[^.]+$/, "");
              return base === tail && f !== imp.source_file;
            });
          }
        }

        if (targetFile) {
          const tgtId = fileNodes.get(targetFile);
          if (tgtId && tgtId !== srcId) {
            insEdge.run(srcId, tgtId, "imports", specNorm.startsWith(".") ? "exact" : "inferred", 1);
            let set = importedFilesBySource.get(imp.source_file);
            if (!set) {
              set = new Set<string>();
              importedFilesBySource.set(imp.source_file, set);
            }
            set.add(targetFile);
          }
        }
      }

      // Build 2-hop transitive import/require closure so A -> functions.php -> SettingService.php resolves cleanly
      const transitiveImports = new Map<string, Set<string>>();
      for (const [srcFile, direct] of importedFilesBySource.entries()) {
        const expanded = new Set<string>(direct);
        for (const mid of direct) {
          const hop2 = importedFilesBySource.get(mid);
          if (hop2) {
            for (const f2 of hop2) {
              if (f2 !== srcFile) expanded.add(f2);
            }
          }
        }
        transitiveImports.set(srcFile, expanded);
      }

      const isNoiseDefinitionFile = (f: string): boolean =>
        /(^|\/)(install|install_success|setup|migrate|seed)\.php$/i.test(f) ||
        /(^|\/)licensing\/login\.php$/i.test(f);

      // Symbol call / inheritance / test edges (STRICT LANGUAGE ISOLATION + OWNER TYPE + TRANSITIVE INCLUDE PRIORITY)
      for (const r of rawRels) {
        const srcId =
          byFileAndName.get(`${r.source_file}::${r.source_name}`) ??
          fileNodes.get(r.source_file);
        if (!srcId) continue;
        // Use the actual source symbol's language (so inline <script> JS inside .php is isolated from PHP)
        const srcLang = symLangById.get(srcId) ?? fileLang.get(r.source_file) ?? "";

        // 0. Exact owner resolution from local type inference ($wa = new WhatsAppManager(); $wa->send())
        //    or static calls (ClassName::method()) or $this->method()
        if (r.targetOwner) {
          const exactOwnedId = byOwnerAndName.get(
            `${r.targetOwner.toLowerCase()}::${r.target_name.toLowerCase()}`,
          );
          if (exactOwnedId && exactOwnedId !== srcId) {
            const ownerLang = symLangById.get(exactOwnedId) ?? "";
            if (isCompatibleLang(srcLang, ownerLang)) {
              insEdge.run(srcId, exactOwnedId, r.kind, "exact", r.line);
              continue;
            }
          }
        }

        const targets = byName.get(r.target_name);
        if (!targets || targets.length === 0) continue;

        const compatible = targets.filter(
          (t) => t.id !== srcId && isCompatibleLang(srcLang, t.language),
        );
        if (compatible.length === 0) continue;

        // 1. Prefer same-file match (exact)
        const sameFile = compatible.find((t) => t.file === r.source_file);
        if (sameFile) {
          insEdge.run(srcId, sameFile.id, r.kind, "exact", r.line);
          continue;
        }

        // 2. Prefer symbols defined in explicitly imported/required files (direct first, then 2-hop transitive)
        const directSet = importedFilesBySource.get(r.source_file);
        if (directSet && directSet.size > 0) {
          const fromDirect = compatible.filter((t) => directSet.has(t.file) && !isNoiseDefinitionFile(t.file));
          if (fromDirect.length > 0) {
            const conf: Confidence = fromDirect.length === 1 ? "exact" : "inferred";
            insEdge.run(srcId, fromDirect[0].id, r.kind, conf, r.line);
            continue;
          }
        }

        const transSet = transitiveImports.get(r.source_file);
        if (transSet && transSet.size > 0) {
          const fromTrans = compatible.filter((t) => transSet.has(t.file) && !isNoiseDefinitionFile(t.file));
          if (fromTrans.length > 0) {
            const conf: Confidence = fromTrans.length === 1 ? "exact" : "inferred";
            insEdge.run(srcId, fromTrans[0].id, r.kind, conf, r.line);
            continue;
          }
        }

        // 3. Fallback: exported match (avoid install_success/install/setup/licensing login noise files)
        const exportedTargets = compatible.filter(
          (t) => t.exported === 1 && !isNoiseDefinitionFile(t.file),
        );
        const pool = exportedTargets.length > 0 ? exportedTargets : compatible.filter((t) => t.exported === 1);
        const picked = pool.slice(0, 1);
        const conf: Confidence = pool.length === 1 ? "exact" : "inferred";
        for (const t of picked) {
          insEdge.run(srcId, t.id, r.kind, conf, r.line);
        }
      }

      // Resolve DB query edges (Prisma / SQL / ORM) -> table/model symbols (case-insensitive)
      const tableAndModelMap = new Map<string, string>();
      for (const s of allSymbols) {
        if ((s.kind === "table" || s.kind === "model") && !s.id.startsWith("db::table:")) {
          tableAndModelMap.set(s.name.toLowerCase(), s.id);
        }
      }
      const rawDbs = this.db
        .prepare("SELECT source_file, source_name, table_name, op, line FROM raw_db_queries")
        .all() as Array<{
        source_file: string;
        source_name: string;
        table_name: string;
        op: string;
        line: number;
      }>;

      // Count table references so frequently queried MySQL tables get synthesized as real graph nodes
      // even when CREATE TABLE lives in an external dump or migration script.
      const tableFreq = new Map<string, { display: string; count: number }>();
      for (const q of rawDbs) {
        const clean = q.table_name.split(".").pop()?.trim() ?? "";
        const key = clean.toLowerCase();
        if (!key || key.length < 3 || !/^[a-z][a-z0-9_]*$/.test(key)) continue;
        const entry = tableFreq.get(key) ?? { display: clean, count: 0 };
        entry.count++;
        tableFreq.set(key, entry);
      }

      const insVirtualTable = this.db.prepare(`
        INSERT OR IGNORE INTO symbols
        (id, name, kind, language, file, line, end_line, signature, exported, is_test, structural_hash, token_keywords, status)
        VALUES (?, ?, 'table', 'sql', ?, 1, 1, ?, 1, 0, ?, ?, 'idle')
      `);
      for (const [key, info] of tableFreq.entries()) {
        if (tableAndModelMap.has(key) || info.count < 2) continue;
        const vId = `db::table:${key}`;
        insVirtualTable.run(vId, info.display, `db/${info.display}`, `TABLE ${info.display}`, key, key);
        tableAndModelMap.set(key, vId);
      }

      for (const q of rawDbs) {
        const srcId =
          byFileAndName.get(`${q.source_file}::${q.source_name}`) ??
          fileNodes.get(q.source_file);
        if (!srcId) continue;
        const cleanTable = q.table_name.split(".").pop()?.toLowerCase() ?? "";
        const tgtId =
          tableAndModelMap.get(cleanTable) ??
          tableAndModelMap.get(cleanTable.replace(/s$/, "")) ??
          tableAndModelMap.get(`${cleanTable}s`);
        if (tgtId && tgtId !== srcId) {
          insEdge.run(srcId, tgtId, "queries", "inferred", q.line);
        }
      }

      // Resolve API consumer calls (fetch / axios / $.ajax) -> backend route symbols
      const routeSymbols = allSymbols
        .filter((s) => s.kind === "route")
        .map((s) => {
          const parts = s.name.split(" ");
          const method = parts[0] ?? "ANY";
          const routePath = parts.slice(1).join(" ").replace(/\/+$/, "");
          return { id: s.id, method, routePath };
        });
      const rawApis = this.db
        .prepare("SELECT source_file, source_name, method, route_path, line FROM raw_api_calls")
        .all() as Array<{
        source_file: string;
        source_name: string;
        method: string;
        route_path: string;
        line: number;
      }>;
      for (const api of rawApis) {
        const srcId =
          byFileAndName.get(`${api.source_file}::${api.source_name}`) ??
          fileNodes.get(api.source_file);
        if (!srcId) continue;

        // Resolve relative API paths against the calling file's directory (e.g. ../api/chat/send.php)
        const srcDir = path.posix.dirname(api.source_file);
        const cleaned = api.route_path.replace(/\\/g, "/").replace(/\/+$/, "").split("?")[0];
        const normalizedRel = cleaned.startsWith("/")
          ? cleaned
          : `/${path.posix.normalize(path.posix.join(srcDir, cleaned)).replace(/^\/+/, "")}`;
        const strippedPrefix = `/${cleaned.replace(/^(\.\.\/|\.\/)+/, "").replace(/^\/+/, "")}`;

        for (const rt of routeSymbols) {
          if (!rt.routePath) continue;
          const matchesPath =
            normalizedRel === rt.routePath ||
            strippedPrefix === rt.routePath ||
            normalizedRel.endsWith(rt.routePath) ||
            rt.routePath.endsWith(strippedPrefix);
          const methodMatch = rt.method === "ANY" || api.method === "ANY" || rt.method === api.method;
          if (matchesPath && methodMatch) {
            insEdge.run(srcId, rt.id, "exposes", "inferred", api.line);
          }
        }
      }

      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  public getStats(): WorkspaceStats {
    const totalFiles = (this.db.prepare("SELECT COUNT(*) as c FROM files").get() as { c: number }).c;
    const totalSymbols = (this.db.prepare("SELECT COUNT(*) as c FROM symbols").get() as { c: number }).c;
    const totalEdges = (this.db.prepare("SELECT COUNT(*) as c FROM edges").get() as { c: number }).c;
    const langRows = this.db
      .prepare("SELECT language, COUNT(*) as c FROM files GROUP BY language ORDER BY c DESC")
      .all() as Array<{ language: string; c: number }>;
    const languages: Record<string, number> = {};
    for (const r of langRows) languages[r.language] = r.c;

    const metaRow = this.db
      .prepare("SELECT value FROM meta WHERE key = 'last_indexed_at'")
      .get() as { value: string } | undefined;

    return {
      workspace: this.workspace,
      totalFiles,
      totalSymbols,
      totalEdges,
      languages,
      lastIndexedAt: metaRow ? Number(metaRow.value) : 0,
    };
  }

  public searchSymbols(query: string, limit = 15): Array<SymbolNode & { status: ActivityStatus }> {
    const cleaned = query
      .trim()
      .replace(/[^\w\u0600-\u06FF\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2)
      .map((w) => `${w}*`)
      .join(" OR ");

    if (!cleaned) {
      return this.db
        .prepare(
          `SELECT id, name, kind, language, file, line, end_line as endLine, signature,
                  exported, is_test as isTest, structural_hash as structuralHash,
                  token_keywords as tokenKeywords, status
           FROM symbols WHERE kind != 'file' LIMIT ?`,
        )
        .all(limit) as unknown as Array<SymbolNode & { status: ActivityStatus }>;
    }

    try {
      const rows = this.db
        .prepare(
          `SELECT s.id, s.name, s.kind, s.language, s.file, s.line, s.end_line as endLine,
                  s.signature, s.exported, s.is_test as isTest,
                  s.structural_hash as structuralHash, s.token_keywords as tokenKeywords, s.status
           FROM symbols_fts f
           JOIN symbols s ON s.id = f.id
           WHERE symbols_fts MATCH ?
           ORDER BY rank
           LIMIT ?`,
        )
        .all(cleaned, limit) as unknown as Array<SymbolNode & { status: ActivityStatus }>;
      if (rows.length > 0) return rows;
    } catch {
      // Fallback to LIKE below
    }

    const like = `%${query.trim()}%`;
    return this.db
      .prepare(
        `SELECT id, name, kind, language, file, line, end_line as endLine, signature,
                exported, is_test as isTest, structural_hash as structuralHash,
                token_keywords as tokenKeywords, status
         FROM symbols
         WHERE name LIKE ? OR signature LIKE ? OR file LIKE ?
         LIMIT ?`,
      )
      .all(like, like, like, limit) as unknown as Array<SymbolNode & { status: ActivityStatus }>;
  }

  public getSymbolByIdOrName(query: string): (SymbolNode & { status: ActivityStatus }) | null {
    const byId = this.db
      .prepare(
        `SELECT id, name, kind, language, file, line, end_line as endLine, signature,
                exported, is_test as isTest, structural_hash as structuralHash,
                token_keywords as tokenKeywords, status
         FROM symbols WHERE id = ?`,
      )
      .get(query) as (SymbolNode & { status: ActivityStatus }) | undefined;
    if (byId) return byId;

    const exact = this.db
      .prepare(
        `SELECT id, name, kind, language, file, line, end_line as endLine, signature,
                exported, is_test as isTest, structural_hash as structuralHash,
                token_keywords as tokenKeywords, status
         FROM symbols WHERE name = ? AND kind != 'file'
         ORDER BY exported DESC, is_test ASC LIMIT 1`,
      )
      .get(query) as (SymbolNode & { status: ActivityStatus }) | undefined;
    if (exact) return exact;

    return this.searchSymbols(query, 1)[0] ?? null;
  }

  public getNeighbors(symbolId: string): {
    callers: IndexedEdgeView[];
    callees: IndexedEdgeView[];
  } {
    const callers = this.db
      .prepare(
        `SELECT e.source_id as sourceId, e.target_id as targetId, e.kind, e.confidence, e.line,
                s.name as sourceName, s.file as sourceFile
         FROM edges e
         JOIN symbols s ON s.id = e.source_id
         WHERE e.target_id = ?
         LIMIT 50`,
      )
      .all(symbolId) as unknown as IndexedEdgeView[];

    const callees = this.db
      .prepare(
        `SELECT e.source_id as sourceId, e.target_id as targetId, e.kind, e.confidence, e.line,
                s.name as targetName, s.file as targetFile
         FROM edges e
         JOIN symbols s ON s.id = e.target_id
         WHERE e.source_id = ?
         LIMIT 50`,
      )
      .all(symbolId) as unknown as IndexedEdgeView[];

    return { callers, callees };
  }

  public getImpactRadius(
    symbolId: string,
    maxDepth = 2,
  ): Array<{
    depth: number;
    id: string;
    name: string;
    kind: SymbolKind;
    file: string;
    line: number;
    edgeKind: EdgeKind;
    confidence: Confidence;
    status: ActivityStatus;
  }> {
    const visited = new Set<string>([symbolId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: symbolId, depth: 0 }];
    const results: Array<{
      depth: number;
      id: string;
      name: string;
      kind: SymbolKind;
      file: string;
      line: number;
      edgeKind: EdgeKind;
      confidence: Confidence;
      status: ActivityStatus;
    }> = [];

    const stmt = this.db.prepare(
      `SELECT e.source_id as id, e.kind as edgeKind, e.confidence,
              s.name, s.kind, s.file, s.line, s.status
       FROM edges e
       JOIN symbols s ON s.id = e.source_id
       WHERE e.target_id = ?`,
    );

    while (queue.length > 0 && results.length < 80) {
      const cur = queue.shift()!;
      if (cur.depth >= maxDepth) continue;
      const callers = stmt.all(cur.id) as Array<{
        id: string;
        edgeKind: EdgeKind;
        confidence: Confidence;
        name: string;
        kind: SymbolKind;
        file: string;
        line: number;
        status: ActivityStatus;
      }>;
      for (const c of callers) {
        if (visited.has(c.id)) continue;
        visited.add(c.id);
        results.push({ ...c, depth: cur.depth + 1 });
        queue.push({ id: c.id, depth: cur.depth + 1 });
      }
    }

    return results;
  }

  public findSimilar(params: {
    nameOrQuery: string;
    structuralHash?: string;
    limit?: number;
  }): Array<{
    id: string;
    name: string;
    kind: SymbolKind;
    file: string;
    line: number;
    signature: string;
    score: number;
    reason: "structural_match" | "keyword_overlap";
  }> {
    const limit = params.limit ?? 8;
    const matches = new Map<
      string,
      {
        id: string;
        name: string;
        kind: SymbolKind;
        file: string;
        line: number;
        signature: string;
        score: number;
        reason: "structural_match" | "keyword_overlap";
      }
    >();

    if (params.structuralHash) {
      const exactStruct = this.db
        .prepare(
          `SELECT id, name, kind, file, line, signature
           FROM symbols
           WHERE structural_hash = ? AND kind != 'file'
           LIMIT 10`,
        )
        .all(params.structuralHash) as Array<{
        id: string;
        name: string;
        kind: SymbolKind;
        file: string;
        line: number;
        signature: string;
      }>;
      for (const row of exactStruct) {
        matches.set(row.id, { ...row, score: 0.96, reason: "structural_match" });
      }
    }

    const queryTokens = new Set(
      params.nameOrQuery
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9\u0600-\u06FF]+/)
        .filter((t) => t.length >= 2),
    );

    if (queryTokens.size > 0) {
      const candidates = this.searchSymbols(params.nameOrQuery, 30);
      for (const c of candidates) {
        if (c.kind === "file") continue;
        const symTokens = new Set(
          `${c.name} ${c.tokenKeywords}`
            .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
            .toLowerCase()
            .split(/[^a-z0-9\u0600-\u06FF]+/)
            .filter((t) => t.length >= 2),
        );
        let overlap = 0;
        for (const t of queryTokens) {
          if (symTokens.has(t)) overlap++;
        }
        const score = overlap / Math.max(queryTokens.size, Math.min(symTokens.size, 6));
        if (score >= 0.3 && !matches.has(c.id)) {
          matches.set(c.id, {
            id: c.id,
            name: c.name,
            kind: c.kind,
            file: c.file,
            line: c.line,
            signature: c.signature,
            score: Math.min(0.92, Number(score.toFixed(2))),
            reason: "keyword_overlap",
          });
        }
      }
    }

    return [...matches.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  public setSymbolStatus(symbolId: string, status: ActivityStatus): void {
    this.db.prepare("UPDATE symbols SET status = ? WHERE id = ?").run(status, symbolId);
  }

  public setFileStatus(relFile: string, status: ActivityStatus): void {
    const norm = relFile.replace(/\\/g, "/");
    this.db
      .prepare("UPDATE symbols SET status = ? WHERE file = ? AND kind != 'file'")
      .run(status, norm);
  }

  public markImpacted(symbolId: string, depth = 2): number {
    const impacted = this.getImpactRadius(symbolId, depth);
    const stmt = this.db.prepare(
      "UPDATE symbols SET status = 'impacted' WHERE id = ? AND status = 'idle'",
    );
    let count = 0;
    for (const item of impacted) {
      const info = stmt.run(item.id);
      if (info.changes > 0) count++;
    }
    return count;
  }

  public recordEvent(ev: Omit<LiveEvent, "seq" | "ts">): number {
    const info = this.db
      .prepare(
        "INSERT INTO live_events (ts, action, symbol_id, file, label, status) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(Date.now(), ev.action, ev.symbolId ?? null, ev.file ?? null, ev.label, ev.status);
    return Number(info.lastInsertRowid);
  }

  public getChecklist(): {
    editing: Array<{ id: string; name: string; file: string; line: number }>;
    inspecting: Array<{ id: string; name: string; file: string; line: number }>;
    impactedPending: Array<{ id: string; name: string; file: string; line: number }>;
    duplicateFlags: Array<{ id: string; name: string; file: string; line: number }>;
    verified: Array<{ id: string; name: string; file: string; line: number }>;
  } {
    const q = (status: ActivityStatus) =>
      this.db
        .prepare(
          "SELECT id, name, file, line FROM symbols WHERE status = ? AND kind != 'file' LIMIT 40",
        )
        .all(status) as Array<{ id: string; name: string; file: string; line: number }>;
    return {
      editing: q("editing"),
      inspecting: q("inspecting"),
      impactedPending: q("impacted"),
      duplicateFlags: q("duplicate"),
      verified: q("verified"),
    };
  }

  public resetSessionStatuses(): void {
    this.db.exec("UPDATE symbols SET status = 'idle' WHERE status != 'idle';");
    this.recordEvent({ action: "reset", label: "Session cleared", status: "idle" });
  }

  public getLiveSnapshot(
    sinceSeq = 0,
    maxNodes = 240,
    mode: "focus" | "architecture" | "full" = "full",
    kindFilter?: string,
  ): {
    stats: WorkspaceStats;
    mode: string;
    nodes: Array<{
      id: string;
      name: string;
      kind: SymbolKind;
      language: string;
      file: string;
      folder: string;
      line: number;
      endLine: number;
      signature: string;
      status: ActivityStatus;
      degree?: number;
    }>;
    edges: Array<{
      sourceId: string;
      targetId: string;
      kind: EdgeKind;
      confidence: Confidence;
    }>;
    kindCounts: Record<string, number>;
    events: LiveEvent[];
    latestSeq: number;
  } {
    const stats = this.getStats();
    const kindRows = this.db
      .prepare("SELECT kind, COUNT(*) as c FROM symbols GROUP BY kind ORDER BY c DESC")
      .all() as Array<{ kind: string; c: number }>;
    const kindCounts: Record<string, number> = {};
    for (const r of kindRows) kindCounts[r.kind] = r.c;

    const getFolder = (filePath: string) => {
      const parts = filePath.replace(/\\/g, "/").split("/");
      return parts.length > 1 ? parts.slice(0, -1).join("/") : "/";
    };

    const mapRow = (r: {
      id: string;
      name: string;
      kind: SymbolKind;
      language: string;
      file: string;
      line: number;
      endLine: number;
      signature: string;
      status: ActivityStatus;
      degree?: number;
    }) => ({
      ...r,
      folder: getFolder(r.file),
    });

    const nodeMap = new Map<
      string,
      {
        id: string;
        name: string;
        kind: SymbolKind;
        language: string;
        file: string;
        folder: string;
        line: number;
        endLine: number;
        signature: string;
        status: ActivityStatus;
        degree?: number;
      }
    >();

    if (mode === "architecture") {
      // Show file/route/table/model architecture graph across the whole project
      const rows = this.db
        .prepare(
          `SELECT s.id, s.name, s.kind, s.language, s.file, s.line,
                  s.end_line as endLine, s.signature, s.status,
                  (SELECT COUNT(*) FROM edges e WHERE e.source_id = s.id OR e.target_id = s.id) as degree
           FROM symbols s
           WHERE s.kind IN ('file', 'route', 'table', 'model')
           ORDER BY degree DESC, s.file ASC
           LIMIT ?`,
        )
        .all(Math.max(maxNodes, 220)) as Array<{
        id: string;
        name: string;
        kind: SymbolKind;
        language: string;
        file: string;
        line: number;
        endLine: number;
        signature: string;
        status: ActivityStatus;
        degree: number;
      }>;
      for (const r of rows) nodeMap.set(r.id, mapRow(r));
    } else if (mode === "full") {
      const whereClause = kindFilter
        ? "WHERE s.kind = ?"
        : "WHERE s.kind != 'file'";
      const args = kindFilter ? [kindFilter, Math.max(maxNodes, 280)] : [Math.max(maxNodes, 280)];
      const rows = this.db
        .prepare(
          `SELECT s.id, s.name, s.kind, s.language, s.file, s.line,
                  s.end_line as endLine, s.signature, s.status,
                  (SELECT COUNT(*) FROM edges e WHERE e.source_id = s.id OR e.target_id = s.id) as degree
           FROM symbols s
           ${whereClause}
           ORDER BY CASE s.status
             WHEN 'editing' THEN 1 WHEN 'impacted' THEN 2 WHEN 'duplicate' THEN 3
             WHEN 'inspecting' THEN 4 WHEN 'verified' THEN 5 ELSE 6 END,
             degree DESC, s.exported DESC
           LIMIT ?`,
        )
        .all(...args) as Array<{
        id: string;
        name: string;
        kind: SymbolKind;
        language: string;
        file: string;
        line: number;
        endLine: number;
        signature: string;
        status: ActivityStatus;
        degree: number;
      }>;
      for (const r of rows) nodeMap.set(r.id, mapRow(r));
    } else {
      // Focused live view around active symbols
      const active = this.db
        .prepare(
          `SELECT id, name, kind, language, file, line, end_line as endLine, signature, status
           FROM symbols
           WHERE kind != 'file' AND status != 'idle'
           ORDER BY CASE status
             WHEN 'editing' THEN 1
             WHEN 'duplicate' THEN 2
             WHEN 'impacted' THEN 3
             WHEN 'inspecting' THEN 4
             WHEN 'verified' THEN 5
             ELSE 6 END
           LIMIT ?`,
        )
        .all(maxNodes) as Array<{
        id: string;
        name: string;
        kind: SymbolKind;
        language: string;
        file: string;
        line: number;
        endLine: number;
        signature: string;
        status: ActivityStatus;
      }>;
      for (const r of active) nodeMap.set(r.id, mapRow(r));

      if (active.length > 0 && nodeMap.size < maxNodes) {
        const seedIds = active.slice(0, 16).map((n) => n.id);
        const placeholders = seedIds.map(() => "?").join(",");
        const neighbors = this.db
          .prepare(
            `SELECT DISTINCT s.id, s.name, s.kind, s.language, s.file, s.line,
                    s.end_line as endLine, s.signature, s.status
             FROM edges e
             JOIN symbols s ON (s.id = e.source_id OR s.id = e.target_id)
             WHERE (e.source_id IN (${placeholders}) OR e.target_id IN (${placeholders}))
               AND s.kind != 'file'
             LIMIT ?`,
          )
          .all(...seedIds, ...seedIds, maxNodes - nodeMap.size) as typeof active;
        for (const n of neighbors) {
          if (!nodeMap.has(n.id)) nodeMap.set(n.id, mapRow(n));
        }
      }

      if (nodeMap.size < Math.min(80, maxNodes)) {
        const fallback = this.db
          .prepare(
            `SELECT s.id, s.name, s.kind, s.language, s.file, s.line,
                    s.end_line as endLine, s.signature, s.status,
                    (SELECT COUNT(*) FROM edges e WHERE e.source_id = s.id OR e.target_id = s.id) as degree
             FROM symbols s
             WHERE s.kind != 'file'
             ORDER BY degree DESC, s.exported DESC
             LIMIT ?`,
          )
          .all(maxNodes - nodeMap.size) as typeof active;
        for (const n of fallback) {
          if (!nodeMap.has(n.id)) nodeMap.set(n.id, mapRow(n));
        }
      }
    }

    const ids = [...nodeMap.keys()];
    let edges: Array<{
      sourceId: string;
      targetId: string;
      kind: EdgeKind;
      confidence: Confidence;
    }> = [];

    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(",");
      edges = this.db
        .prepare(
          `SELECT source_id as sourceId, target_id as targetId, kind, confidence
           FROM edges
           WHERE source_id IN (${placeholders}) AND target_id IN (${placeholders})`,
        )
        .all(...ids, ...ids) as typeof edges;

      // In architecture view, also roll up symbol-level edges (calls/queries/tests/exposes) to their owning file nodes
      if (mode === "architecture") {
        const fileIdByPath = new Map<string, string>();
        for (const n of nodeMap.values()) {
          if (n.kind === "file") fileIdByPath.set(n.file, n.id);
        }
        const edgeSeen = new Set(edges.map((e) => `${e.sourceId}|${e.targetId}|${e.kind}`));
        const rolled = this.db
          .prepare(
            `SELECT DISTINCT s1.file as srcFile, s2.file as tgtFile, e.kind, e.confidence
             FROM edges e
             JOIN symbols s1 ON s1.id = e.source_id
             JOIN symbols s2 ON s2.id = e.target_id
             WHERE s1.file != s2.file
             LIMIT 1200`,
          )
          .all() as Array<{
          srcFile: string;
          tgtFile: string;
          kind: EdgeKind;
          confidence: Confidence;
        }>;
        for (const r of rolled) {
          const srcId = fileIdByPath.get(r.srcFile);
          const tgtId = fileIdByPath.get(r.tgtFile);
          if (!srcId || !tgtId || srcId === tgtId) continue;
          const k = `${srcId}|${tgtId}|${r.kind}`;
          if (edgeSeen.has(k)) continue;
          edgeSeen.add(k);
          edges.push({ sourceId: srcId, targetId: tgtId, kind: r.kind, confidence: r.confidence });
        }
      }
    }

    const events = this.db
      .prepare(
        `SELECT seq, ts, action, symbol_id as symbolId, file, label, status
         FROM live_events
         WHERE seq > ?
         ORDER BY seq DESC
         LIMIT 25`,
      )
      .all(sinceSeq) as unknown as LiveEvent[];

    const latestRow = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) as latest FROM live_events")
      .get() as { latest: number };

    return {
      stats,
      mode,
      nodes: [...nodeMap.values()],
      edges,
      kindCounts,
      events,
      latestSeq: latestRow.latest,
    };
  }

  public close(): void {
    this.db.close();
  }

  public runReadOnlyQuery(sql: string, maxRows = 200): {
    columns: string[];
    rows: Array<Record<string, unknown>>;
    rowCount: number;
    durationMs: number;
  } {
    const trimmed = sql.trim().replace(/;+\s*$/, "");
    if (!trimmed) {
      throw new Error("Empty SQL query.");
    }
    if (!/^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(trimmed)) {
      throw new Error("Only read-only queries (SELECT, WITH, PRAGMA, EXPLAIN) are allowed.");
    }
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX)\b/i.test(trimmed)) {
      throw new Error("Mutating SQL keywords are blocked in the read-only query console.");
    }
    const start = Date.now();
    const stmt = this.db.prepare(trimmed);
    const rawRows = stmt.all() as Array<Record<string, unknown>>;
    const rows = rawRows.slice(0, maxRows);
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    return {
      columns,
      rows,
      rowCount: rawRows.length,
      durationMs: Date.now() - start,
    };
  }

  public getCachedExplanation(
    symbolId: string,
    structuralHash: string,
    lang: string,
  ): { explanation: string; provider: string; createdAt: number } | null {
    const row = this.db
      .prepare(
        "SELECT explanation, provider, created_at as createdAt FROM ai_explanations WHERE symbol_id = ? AND structural_hash = ? AND lang = ?",
      )
      .get(symbolId, structuralHash, lang) as
      | { explanation: string; provider: string; createdAt: number }
      | undefined;
    return row ?? null;
  }

  public saveCachedExplanation(
    symbolId: string,
    structuralHash: string,
    lang: string,
    provider: string,
    explanation: string,
  ): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO ai_explanations (symbol_id, structural_hash, lang, provider, explanation, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(symbolId, structuralHash, lang, provider, explanation, Date.now());
  }

  public getTableReadWrite(tableName: string): {
    table: string;
    reads: Array<{ file: string; sourceName: string; op: string; line: number }>;
    writes: Array<{ file: string; sourceName: string; op: string; line: number }>;
  } {
    const clean = tableName.trim().toLowerCase();
    const rows = this.db
      .prepare(
        `SELECT source_file as file, source_name as sourceName, op, line
         FROM raw_db_queries
         WHERE LOWER(table_name) = ? OR LOWER(table_name) = ? OR LOWER(table_name) = ?
         ORDER BY source_file, line
         LIMIT 200`,
      )
      .all(clean, clean.replace(/s$/, ""), `${clean}s`) as Array<{
      file: string;
      sourceName: string;
      op: string;
      line: number;
    }>;
    const reads: typeof rows = [];
    const writes: typeof rows = [];
    for (const r of rows) {
      if (r.op.startsWith("WRITE")) writes.push(r);
      else reads.push(r);
    }
    return { table: tableName, reads, writes };
  }

  public getDynamicRefsForFile(relFile: string): Array<{ line: number; pattern: string; snippet: string }> {
    return this.db
      .prepare("SELECT line, pattern, snippet FROM dynamic_refs WHERE file = ? ORDER BY line LIMIT 40")
      .all(relFile.replace(/\\/g, "/")) as Array<{ line: number; pattern: string; snippet: string }>;
  }

  public getEndToEndFlow(symbolId: string): {
    upstream: Array<{ id: string; name: string; kind: SymbolKind; file: string; line: number; edgeKind: EdgeKind; depth: number }>;
    downstream: Array<{ id: string; name: string; kind: SymbolKind; file: string; line: number; edgeKind: EdgeKind; depth: number }>;
  } {
    const walk = (dir: "up" | "down") => {
      const seen = new Set<string>([symbolId]);
      const q: Array<{ id: string; depth: number }> = [{ id: symbolId, depth: 0 }];
      const out: Array<{ id: string; name: string; kind: SymbolKind; file: string; line: number; edgeKind: EdgeKind; depth: number }> = [];
      const stmt =
        dir === "up"
          ? this.db.prepare(
              `SELECT e.source_id as id, e.kind as edgeKind, s.name, s.kind, s.file, s.line
               FROM edges e JOIN symbols s ON s.id = e.source_id WHERE e.target_id = ? LIMIT 15`,
            )
          : this.db.prepare(
              `SELECT e.target_id as id, e.kind as edgeKind, s.name, s.kind, s.file, s.line
               FROM edges e JOIN symbols s ON s.id = e.target_id WHERE e.source_id = ? LIMIT 15`,
            );
      while (q.length > 0 && out.length < 40) {
        const cur = q.shift()!;
        if (cur.depth >= 3) continue;
        const rows = stmt.all(cur.id) as Array<{
          id: string;
          edgeKind: EdgeKind;
          name: string;
          kind: SymbolKind;
          file: string;
          line: number;
        }>;
        for (const r of rows) {
          if (seen.has(r.id)) continue;
          seen.add(r.id);
          out.push({ ...r, depth: cur.depth + 1 });
          q.push({ id: r.id, depth: cur.depth + 1 });
        }
      }
      return out;
    };
    return { upstream: walk("up"), downstream: walk("down") };
  }

  public getArchitectureHealth(): {
    circularDependencies: string[][];
    unreferencedSymbols: Array<{ name: string; kind: SymbolKind; file: string; line: number }>;
    hotFiles: Array<{ file: string; symbolCount: number; edgeCount: number }>;
    dynamicRefCount: number;
  } {
    // 1. Detect circular file import dependencies (DFS, capped to 20 unique cycles)
    const impRows = this.db
      .prepare(
        `SELECT DISTINCT s1.file as src, s2.file as tgt
         FROM edges e
         JOIN symbols s1 ON s1.id = e.source_id
         JOIN symbols s2 ON s2.id = e.target_id
         WHERE e.kind = 'imports' AND s1.file != s2.file`,
      )
      .all() as Array<{ src: string; tgt: string }>;

    const adj = new Map<string, string[]>();
    for (const r of impRows) {
      const list = adj.get(r.src) ?? [];
      list.push(r.tgt);
      adj.set(r.src, list);
    }

    const cycles: string[][] = [];
    const seenCycleKey = new Set<string>();
    const visitedGlobal = new Set<string>();

    for (const start of adj.keys()) {
      if (cycles.length >= 20) break;
      const stack: string[] = [start];
      const onStack = new Set<string>([start]);

      const dfs = (cur: string, depth: number) => {
        if (depth > 5 || cycles.length >= 20) return;
        for (const nxt of adj.get(cur) ?? []) {
          if (onStack.has(nxt)) {
            const idx = stack.indexOf(nxt);
            if (idx !== -1) {
              const cyc = [...stack.slice(idx), nxt];
              const canon = [...cyc.slice(0, -1)].sort().join("|");
              if (!seenCycleKey.has(canon)) {
                seenCycleKey.add(canon);
                cycles.push(cyc);
              }
            }
          } else if (!visitedGlobal.has(nxt)) {
            onStack.add(nxt);
            stack.push(nxt);
            dfs(nxt, depth + 1);
            stack.pop();
            onStack.delete(nxt);
          }
        }
      };
      dfs(start, 0);
      visitedGlobal.add(start);
    }

    // 2. Unreferenced (potentially dead) functions/methods
    const unreferencedSymbols = this.db
      .prepare(
        `SELECT s.name, s.kind, s.file, s.line
         FROM symbols s
         LEFT JOIN edges e ON e.target_id = s.id
         WHERE e.target_id IS NULL
           AND s.kind IN ('function', 'method')
           AND s.is_test = 0
           AND s.name NOT LIKE '__%'
           AND s.file NOT LIKE '%api/%'
           AND s.file NOT LIKE '%cron/%'
         ORDER BY s.file, s.line
         LIMIT 50`,
      )
      .all() as Array<{ name: string; kind: SymbolKind; file: string; line: number }>;

    // 3. High-coupling "hot" files
    const hotFiles = this.db
      .prepare(
        `SELECT s.file,
                COUNT(DISTINCT s.id) as symbolCount,
                COUNT(e.source_id) as edgeCount
         FROM symbols s
         LEFT JOIN edges e ON e.source_id = s.id OR e.target_id = s.id
         WHERE s.kind != 'table'
         GROUP BY s.file
         ORDER BY edgeCount DESC
         LIMIT 15`,
      )
      .all() as Array<{ file: string; symbolCount: number; edgeCount: number }>;

    const dynamicRefCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM dynamic_refs").get() as { c: number }
    ).c;

    return {
      circularDependencies: cycles,
      unreferencedSymbols,
      hotFiles,
      dynamicRefCount,
    };
  }
}
