import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { exec } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CodeGraphDB } from "../indexer/graph-db.js";
import { getGitChangedFiles, getRecentFixes } from "../indexer/git-history.js";
import { runScopedSyntaxGate } from "../indexer/syntax-gate.js";
import { detectLanguage, IGNORED_DIRS } from "../indexer/languages.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UI_PATH = path.resolve(__dirname, "..", "..", "ui", "live-map.html");
const ALT_UI_PATH = path.resolve(__dirname, "..", "ui", "live-map.html");

function resolveUiPath(): string {
  if (fs.existsSync(ALT_UI_PATH)) return ALT_UI_PATH;
  return DEFAULT_UI_PATH;
}

export interface LiveServerHandle {
  url: string;
  port: number;
  workspace: string;
  close: () => void;
}

export interface LiveServerOptions {
  workspace: string;
  dataDir?: string;
  port?: number;
  openBrowser?: boolean;
}

function shouldIgnoreRelPath(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, "/").split("/");
  for (const part of parts) {
    if (!part) continue;
    if (IGNORED_DIRS.has(part)) return true;
    if (part.startsWith(".") && part !== ".github") return true;
  }
  return false;
}

function openUrlInBrowser(url: string): void {
  const platform = process.platform;
  if (platform === "win32") {
    exec(`start "" "${url}"`, { windowsHide: true }, () => {});
  } else if (platform === "darwin") {
    exec(`open "${url}"`, () => {});
  } else {
    exec(`xdg-open "${url}"`, () => {});
  }
}

export async function startLiveServer(opts: LiveServerOptions): Promise<LiveServerHandle> {
  let activeWorkspace = path.resolve(opts.workspace);
  const dataDir = opts.dataDir;
  let db = new CodeGraphDB(activeWorkspace, dataDir);

  const ensureIndexed = () => {
    if (db.getStats().totalFiles === 0) {
      db.indexWorkspace(false);
    }
  };
  ensureIndexed();

  const sseClients = new Set<http.ServerResponse>();
  let lastDbSignature = "";
  let fileWatcher: fs.FSWatcher | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  const pendingChangedFiles = new Set<string>();

  function getSnapshot(
    sinceSeq = 0,
    maxNodes = 220,
    mode: "focus" | "architecture" | "full" = "architecture",
    kindFilter?: string,
  ) {
    return {
      workspace: activeWorkspace,
      ...db.getLiveSnapshot(sinceSeq, maxNodes, mode, kindFilter),
    };
  }

  function broadcast(payload: unknown): void {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function getDbFileSignature(): string {
    try {
      const s1 = fs.statSync(db.dbPath);
      let wal = "";
      try {
        const s2 = fs.statSync(`${db.dbPath}-wal`);
        wal = `${s2.mtimeMs}:${s2.size}`;
      } catch {
        // no wal
      }
      return `${s1.mtimeMs}:${s1.size}|${wal}`;
    } catch {
      return "";
    }
  }

  function flushFileChanges(): void {
    if (pendingChangedFiles.size === 0) return;
    const files = [...pendingChangedFiles];
    pendingChangedFiles.clear();

    try {
      // Mark changed files as editing immediately, flag impact, then re-index
      for (const rel of files.slice(0, 8)) {
        const sym = db.searchSymbols(path.basename(rel, path.extname(rel)), 3)
          .find((s) => s.file === rel && s.kind !== "file");
        db.setFileStatus(rel, "editing");
        if (sym) {
          db.markImpacted(sym.id, 2);
        }
        db.recordEvent({
          action: "edit",
          file: rel,
          symbolId: sym?.id,
          label: `Changed ${rel}`,
          status: "editing",
        });
      }

      broadcast(getSnapshot(0, 80));

      // Incrementally re-index so new symbols/edges appear immediately
      db.indexWorkspace(false);
      for (const rel of files.slice(0, 8)) {
        db.setFileStatus(rel, "editing");
        const sym = db.searchSymbols(path.basename(rel, path.extname(rel)), 3)
          .find((s) => s.file === rel && s.kind !== "file");
        if (sym) db.markImpacted(sym.id, 2);
      }
      lastDbSignature = getDbFileSignature();
      broadcast(getSnapshot(0, 80));
    } catch {
      // Keep watcher alive on transient write locks
    }
  }

  function attachWatcher(): void {
    if (fileWatcher) {
      try { fileWatcher.close(); } catch {}
      fileWatcher = null;
    }
    try {
      fileWatcher = fs.watch(activeWorkspace, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const rel = filename.toString().replace(/\\/g, "/");
        if (shouldIgnoreRelPath(rel)) return;
        if (!detectLanguage(rel)) return;
        pendingChangedFiles.add(rel);
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(flushFileChanges, 350);
      });
      fileWatcher.on("error", () => {});
    } catch {
      // Fallback: DB/poll still works
    }
  }

  function switchWorkspace(nextPath: string): { ok: boolean; error?: string } {
    const resolved = path.resolve(nextPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return { ok: false, error: `Directory not found: ${resolved}` };
    }
    try { db.close(); } catch {}
    activeWorkspace = resolved;
    db = new CodeGraphDB(activeWorkspace, dataDir);
    ensureIndexed();
    attachWatcher();
    lastDbSignature = getDbFileSignature();
    broadcast(getSnapshot(0, 80));
    return { ok: true };
  }

  attachWatcher();
  lastDbSignature = getDbFileSignature();

  // Detect external updates written by ANY MCP server or hook (Antigravity, Kilo Code, Cursor, etc.)
  const dbPollTimer = setInterval(() => {
    if (sseClients.size === 0) return;
    const sig = getDbFileSignature();
    if (sig && sig !== lastDbSignature) {
      lastDbSignature = sig;
      try {
        broadcast(getSnapshot(0, 220, "architecture"));
      } catch {
        // ignore transient read error
      }
    }
  }, 400);

  function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
        if (body.length > 64 * 1024) req.destroy();
      });
      req.on("end", () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch {
          resolve({});
        }
      });
      req.on("error", () => resolve({}));
    });
  }

  function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, workspace: activeWorkspace, port: boundPort });
    }

    if (req.method === "GET" && pathname === "/api/trace") {
      const symbolId = reqUrl.searchParams.get("id") || "";
      if (!symbolId) return sendJson(res, 400, { error: "Missing id" });
      const sym = db.getSymbolByIdOrName(symbolId);
      if (!sym) return sendJson(res, 404, { error: "Symbol not found" });
      const neighbors = db.getNeighbors(sym.id);
      const impact = db.getImpactRadius(sym.id, 2);
      const tableRW = sym.kind === "table" || sym.kind === "model" ? db.getTableReadWrite(sym.name) : null;
      const dynamicRefs = sym.kind === "table" ? [] : db.getDynamicRefsForFile(sym.file);
      return sendJson(res, 200, {
        symbol: sym,
        callers: neighbors.callers,
        callees: neighbors.callees,
        impact,
        tableRW,
        dynamicRefs,
      });
    }

    if (req.method === "GET" && pathname === "/api/detect-changes") {
      ensureIndexed();
      const gitRes = getGitChangedFiles(db.workspace);
      if (!gitRes.isGitRepo) {
        return sendJson(res, 200, { ok: true, isGitRepo: false, changedFiles: [], impacted: [] });
      }
      const impacted = new Map<string, { id: string; name: string; file: string; line: number; depth: number; confidence: string }>();
      const touched: Array<{ id: string; name: string; kind: string; file: string; line: number }> = [];
      for (const f of gitRes.files.slice(0, 40)) {
        const syms = db.searchSymbols(f.file, 25).filter((s) => s.file === f.file && s.kind !== "file");
        for (const s of syms) {
          touched.push({ id: s.id, name: s.name, kind: s.kind, file: s.file, line: s.line });
          for (const item of db.getImpactRadius(s.id, 2)) {
            if (!impacted.has(item.id)) {
              impacted.set(item.id, {
                id: item.id,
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
      return sendJson(res, 200, {
        ok: true,
        isGitRepo: true,
        changedFiles: gitRes.files,
        touchedSymbols: touched.slice(0, 60),
        impacted: [...impacted.values()].slice(0, 80),
        syntaxChecks,
      });
    }

    if (req.method === "GET" && pathname === "/api/health-report") {
      ensureIndexed();
      return sendJson(res, 200, { ok: true, ...db.getArchitectureHealth() });
    }

    if (req.method === "GET" && pathname === "/api/flow") {
      const symbolId = reqUrl.searchParams.get("id") || "";
      if (!symbolId) return sendJson(res, 400, { ok: false, error: "Missing id" });
      const sym = db.getSymbolByIdOrName(symbolId);
      if (!sym) return sendJson(res, 404, { ok: false, error: "Symbol not found" });
      const flow = db.getEndToEndFlow(sym.id);
      return sendJson(res, 200, { ok: true, symbol: sym, ...flow });
    }

    if (req.method === "POST" && pathname === "/api/models") {
      const body = await readJsonBody(req);
      const baseUrl = String(body.aiBaseUrl || "http://localhost:11434/v1").replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
      const apiKey = String(body.aiApiKey || "").trim();
      try {
        const headers: Record<string, string> = {};
        if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
        const endpoint = `${baseUrl}/models`;
        const resp = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) });
        if (!resp.ok) {
          return sendJson(res, 502, { ok: false, error: `HTTP ${resp.status} from ${endpoint}`, models: [] });
        }
        const json = (await resp.json()) as { data?: Array<{ id?: string; name?: string }> };
        const models = (json.data || [])
          .map((m) => String(m.id || m.name || "").trim())
          .filter(Boolean)
          .slice(0, 80);
        return sendJson(res, 200, { ok: true, models });
      } catch (err) {
        return sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err), models: [] });
      }
    }

    if (req.method === "GET" && pathname === "/api/settings") {
      const settingsPath = path.join(path.dirname(db.dbPath), "settings.json");
      let settings = {
        lang: "en",
        defaultMode: "architecture",
        maxNodes: 120,
        pollMs: 2500,
        showLabels: true,
        animations: true,
        showInferred: true,
        autoFocusOnEdit: true,
        edgeStyle: "curved",
        aiProvider: "editor",
        aiEditorModelId: "",
        aiBaseUrl: "http://localhost:11434/v1",
        aiModel: "",
        aiApiKey: "",
      };
      try {
        if (fs.existsSync(settingsPath)) {
          settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsPath, "utf8")) };
        }
      } catch {}
      return sendJson(res, 200, settings);
    }

    if (req.method === "POST" && pathname === "/api/settings") {
      const body = await readJsonBody(req);
      const settingsPath = path.join(path.dirname(db.dbPath), "settings.json");
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      let current: Record<string, unknown> = {};
      try {
        if (fs.existsSync(settingsPath)) current = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      } catch {}
      const merged = { ...current, ...body };
      fs.writeFileSync(settingsPath, JSON.stringify(merged, null, 2), "utf8");
      return sendJson(res, 200, { ok: true, settings: merged });
    }

    if (req.method === "POST" && pathname === "/api/explain") {
      const body = await readJsonBody(req);
      const symbolId = typeof body.symbol === "string" ? body.symbol : "";
      const lang = typeof body.lang === "string" ? body.lang : "en";
      const force = Boolean(body.force);
      const question = typeof body.question === "string" ? body.question.trim() : "";
      const saveText = typeof body.saveExplanation === "string" ? body.saveExplanation : "";
      const provider = typeof body.provider === "string" ? body.provider : "ide-model";

      if (!symbolId) return sendJson(res, 400, { ok: false, error: "Missing symbol" });
      try {
        ensureIndexed();
        const sym = db.getSymbolByIdOrName(symbolId);
        if (!sym) return sendJson(res, 404, { ok: false, error: `Symbol not found: ${symbolId}` });

        if (saveText.trim()) {
          db.saveCachedExplanation(sym.id, sym.structuralHash, lang, provider, saveText.trim());
          return sendJson(res, 200, { ok: true, saved: true });
        }

        if (!force && !question) {
          const cached = db.getCachedExplanation(sym.id, sym.structuralHash, lang);
          if (cached) {
            return sendJson(res, 200, {
              ok: true,
              cached: true,
              provider: cached.provider,
              explanation: cached.explanation,
              symbol: sym,
            });
          }
        }

        // Build compact code slice + relationship context for zero-waste AI explanation
        const { callers, callees } = db.getNeighbors(sym.id);
        const impact = db.getImpactRadius(sym.id, 2);
        let codeSlice = "";
        try {
          const abs = path.join(db.workspace, sym.file);
          const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
          const start = Math.max(1, sym.line - 2);
          const end = Math.min(lines.length, Math.min(sym.endLine + 2, sym.line + 70));
          codeSlice = lines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`).join("\n");
        } catch {
          codeSlice = sym.signature;
        }

        const LANG_NAMES: Record<string, string> = {
          en: "English", ar: "Arabic", fr: "French", es: "Spanish", de: "German",
          tr: "Turkish", ru: "Russian", pt: "Portuguese", zh: "Chinese", ja: "Japanese",
          it: "Italian", ko: "Korean", hi: "Hindi", id: "Indonesian",
        };
        const detectQuestionLang = (text: string, fallbackLang: string): string => {
          if (!text) return LANG_NAMES[fallbackLang] ?? "English";
          if (/[\u0600-\u06FF]/.test(text)) return "Arabic";
          if (/[\u0900-\u097F]/.test(text)) return "Hindi";
          if (/[\uAC00-\uD7AF]/.test(text)) return "Korean";
          if (/[\u3040-\u30FF]/.test(text)) return "Japanese";
          if (/[\u4E00-\u9FFF]/.test(text)) return "Chinese";
          if (/[\u0400-\u04FF]/.test(text)) return "Russian";
          if (/[ğüşöçıİĞÜŞÖÇ]/.test(text)) return "Turkish";
          return "the exact same language as the user's question";
        };
        const langName = question ? detectQuestionLang(question, lang) : (LANG_NAMES[lang] ?? "English");

        const callersText = callers.slice(0, 12).map((c) => `${c.sourceName} (${c.sourceFile}, ${c.kind}/${c.confidence})`).join(", ") || "none";
        const calleesText = callees.slice(0, 12).map((c) => `${c.targetName} (${c.targetFile}, ${c.kind}/${c.confidence})`).join(", ") || "none";

        const prompt = [
          question
            ? `Answer the user's question about the following code symbol concisely in ${langName}.`
            : `Explain the following code symbol concisely in ${langName}.`,
          question
            ? `User Question: ${question}`
            : `Focus on: (1) what it does, (2) how it connects to callers/callees/DB/API, and (3) what breaks if it changes.`,
          ``,
          `Symbol: ${sym.name} [${sym.kind}] (${sym.file}:${sym.line}-${sym.endLine})`,
          `Callers (${callers.length}): ${callersText}`,
          `Callees (${callees.length}): ${calleesText}`,
          `Impact Radius (depth 2): ${impact.length} symbol(s)`,
          ``,
          `Code:`,
          codeSlice,
        ].join("\n");

        return sendJson(res, 200, {
          ok: true,
          cached: false,
          symbol: sym,
          lang,
          langName,
          prompt,
          codeSlice,
        });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (req.method === "POST" && pathname === "/api/ai-chat") {
      const body = await readJsonBody(req);
      const symbolId = typeof body.symbol === "string" ? body.symbol : "";
      const lang = typeof body.lang === "string" ? body.lang : "en";
      const question = typeof body.question === "string" ? body.question.trim() : "";
      const history = Array.isArray(body.history) ? body.history : [];

      const settingsPath = path.join(path.dirname(db.dbPath), "settings.json");
      let savedSettings: Record<string, unknown> = {};
      try {
        if (fs.existsSync(settingsPath)) savedSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      } catch {}

      const baseUrl = String(body.aiBaseUrl || savedSettings.aiBaseUrl || "http://localhost:11434/v1").replace(/\/+$/, "");
      const model = String(body.aiModel || savedSettings.aiModel || "").trim();
      const apiKey = String(body.aiApiKey || savedSettings.aiApiKey || "").trim();

      if (!symbolId) return sendJson(res, 400, { ok: false, error: "Missing symbol" });
      if (!model) {
        return sendJson(res, 400, {
          ok: false,
          code: "ai_unconfigured",
          error: "Set AI Model in Settings → AI Provider (e.g. Ollama, OpenRouter, Gemini, or local proxy).",
        });
      }

      try {
        ensureIndexed();
        const sym = db.getSymbolByIdOrName(symbolId);
        if (!sym) return sendJson(res, 404, { ok: false, error: `Symbol not found: ${symbolId}` });

        const { callers, callees } = db.getNeighbors(sym.id);
        const impact = db.getImpactRadius(sym.id, 2);
        let codeSlice = "";
        try {
          const abs = path.join(db.workspace, sym.file);
          const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
          const start = Math.max(1, sym.line - 2);
          const end = Math.min(lines.length, Math.min(sym.endLine + 2, sym.line + 70));
          codeSlice = lines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`).join("\n");
        } catch {
          codeSlice = sym.signature;
        }

        const LANG_NAMES: Record<string, string> = {
          en: "English", ar: "Arabic", fr: "French", es: "Spanish", de: "German",
          tr: "Turkish", ru: "Russian", pt: "Portuguese", zh: "Chinese", ja: "Japanese",
          it: "Italian", ko: "Korean", hi: "Hindi", id: "Indonesian",
        };
        const detectQuestionLang = (text: string, fallbackLang: string): string => {
          if (!text) return LANG_NAMES[fallbackLang] ?? "English";
          if (/[\u0600-\u06FF]/.test(text)) return "Arabic";
          if (/[\u0900-\u097F]/.test(text)) return "Hindi";
          if (/[\uAC00-\uD7AF]/.test(text)) return "Korean";
          if (/[\u3040-\u30FF]/.test(text)) return "Japanese";
          if (/[\u4E00-\u9FFF]/.test(text)) return "Chinese";
          if (/[\u0400-\u04FF]/.test(text)) return "Russian";
          if (/[ğüşöçıİĞÜŞÖÇ]/.test(text)) return "Turkish";
          return "the exact same language as the user's question";
        };
        const langName = question ? detectQuestionLang(question, lang) : (LANG_NAMES[lang] ?? "English");
        const callersText = callers.slice(0, 12).map((c) => `${c.sourceName} (${c.sourceFile}, ${c.kind}/${c.confidence})`).join(", ") || "none";
        const calleesText = callees.slice(0, 12).map((c) => `${c.targetName} (${c.targetFile}, ${c.kind}/${c.confidence})`).join(", ") || "none";

        const systemPrompt = [
          `You are CodeGraph Sentinel AI, a precise code architecture assistant.`,
          `Always reply strictly in ${langName}. Be clear, concise, and concrete.`,
          `Active symbol: ${sym.name} [${sym.kind}] (${sym.file}:${sym.line}-${sym.endLine})`,
          `Callers (${callers.length}): ${callersText}`,
          `Callees (${callees.length}): ${calleesText}`,
          `Impact Radius (depth 2): ${impact.length} symbol(s)`,
          `Code:\n${codeSlice}`,
        ].join("\n");

        const messages: Array<{ role: string; content: string }> = [{ role: "system", content: systemPrompt }];
        for (const h of history.slice(-6)) {
          if (h && typeof h === "object" && typeof (h as { role?: unknown }).role === "string" && typeof (h as { content?: unknown }).content === "string") {
            const role = (h as { role: string }).role;
            if (role === "user" || role === "assistant") {
              messages.push({ role, content: (h as { content: string }).content });
            }
          }
        }
        messages.push({
          role: "user",
          content: question || `Explain what this symbol does, how it connects to its callers/callees/DB/API, and what breaks if it changes.`,
        });

        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

        const endpoint = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
        const resp = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({ model, messages, temperature: 0.2 }),
          signal: AbortSignal.timeout(45000),
        });

        if (!resp.ok) {
          const errText = await resp.text().catch(() => "");
          return sendJson(res, 502, {
            ok: false,
            error: `AI provider HTTP ${resp.status}: ${errText.slice(0, 200)}`,
          });
        }

        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const explanation = json.choices?.[0]?.message?.content?.trim() || "";
        if (!explanation) {
          return sendJson(res, 502, { ok: false, error: "AI provider returned an empty response." });
        }

        if (!question) {
          db.saveCachedExplanation(sym.id, sym.structuralHash, lang, model, explanation);
        }
        return sendJson(res, 200, { ok: true, provider: model, explanation });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (req.method === "POST" && pathname === "/api/query") {
      const body = await readJsonBody(req);
      const sql = typeof body.sql === "string" ? body.sql : "";
      try {
        ensureIndexed();
        const result = db.runReadOnlyQuery(sql, 200);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (req.method === "POST" && pathname === "/api/run-action") {
      const body = await readJsonBody(req);
      const op = String(body.op || "");
      const target = String(body.symbol || "");
      try {
        ensureIndexed();
        const sym = db.getSymbolByIdOrName(target);
        if (!sym) return sendJson(res, 404, { ok: false, error: `Symbol not found: ${target}` });

        if (op === "trace") {
          const { callers, callees } = db.getNeighbors(sym.id);
          db.setSymbolStatus(sym.id, "inspecting");
          for (const c of callers.slice(0, 20)) db.setSymbolStatus(c.sourceId, "inspecting");
          for (const c of callees.slice(0, 20)) db.setSymbolStatus(c.targetId, "inspecting");
          db.recordEvent({
            action: "inspect",
            symbolId: sym.id,
            file: sym.file,
            label: `Tracing ${sym.name} (${callers.length} callers, ${callees.length} callees)`,
            status: "inspecting",
          });
          lastDbSignature = getDbFileSignature();
          broadcast(getSnapshot(0, 240, "focus"));
          return sendJson(res, 200, { ok: true, op, symbol: sym, callers, callees });
        }

        if (op === "impact") {
          const impact = db.getImpactRadius(sym.id, 3);
          db.setSymbolStatus(sym.id, "editing");
          const flagged = db.markImpacted(sym.id, 3);
          db.recordEvent({
            action: "impact",
            symbolId: sym.id,
            file: sym.file,
            label: `Impact radius for ${sym.name}: ${impact.length} connected (${flagged} flagged)`,
            status: "impacted",
          });
          lastDbSignature = getDbFileSignature();
          broadcast(getSnapshot(0, 240, "focus"));
          return sendJson(res, 200, { ok: true, op, symbol: sym, impact, flagged });
        }

        if (op === "similar") {
          const matches = db.findSimilar({
            nameOrQuery: sym.name,
            structuralHash: sym.structuralHash,
            limit: 10,
          }).filter((m) => m.id !== sym.id);
          if (matches.length > 0 && matches[0].score >= 0.7) {
            db.setSymbolStatus(matches[0].id, "duplicate");
            db.recordEvent({
              action: "duplicate",
              symbolId: matches[0].id,
              file: matches[0].file,
              label: `Similar to ${sym.name}: ${matches[0].name} (${Math.round(matches[0].score * 100)}%)`,
              status: "duplicate",
            });
            lastDbSignature = getDbFileSignature();
            broadcast(getSnapshot(0, 240, "focus"));
          }
          return sendJson(res, 200, { ok: true, op, symbol: sym, matches });
        }

        if (op === "fixes") {
          const fixes = getRecentFixes(db.workspace, { file: sym.file, symbol: sym.name, limit: 12 });
          return sendJson(res, 200, { ok: true, op, symbol: sym, ...fixes });
        }

        if (op === "slice") {
          const abs = path.join(db.workspace, sym.file);
          const content = fs.readFileSync(abs, "utf8");
          const lines = content.split(/\r?\n/);
          const start = Math.max(1, sym.line - 3);
          const end = Math.min(lines.length, Math.min(sym.endLine + 3, sym.line + 80));
          const code = lines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`).join("\n");
          db.setSymbolStatus(sym.id, "inspecting");
          db.recordEvent({
            action: "inspect",
            symbolId: sym.id,
            file: sym.file,
            label: `Sliced ${sym.name} (${start}-${end})`,
            status: "inspecting",
          });
          lastDbSignature = getDbFileSignature();
          broadcast(getSnapshot(0, 240, "focus"));
          return sendJson(res, 200, { ok: true, op, symbol: sym, start, end, code });
        }

        if (op === "verify") {
          db.setSymbolStatus(sym.id, "verified");
          db.recordEvent({
            action: "verify",
            symbolId: sym.id,
            file: sym.file,
            label: `Verified ${sym.name}`,
            status: "verified",
          });
          lastDbSignature = getDbFileSignature();
          broadcast(getSnapshot(0, 240, "focus"));
          return sendJson(res, 200, { ok: true, op, symbol: sym, status: "verified" });
        }

        return sendJson(res, 400, { ok: false, error: `Unknown op: ${op}` });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (req.method === "GET" && pathname === "/api/snapshot") {
      const sinceSeq = Number(reqUrl.searchParams.get("sinceSeq") || "0");
      const maxNodes = Math.min(450, Math.max(20, Number(reqUrl.searchParams.get("maxNodes") || "220")));
      const rawMode = reqUrl.searchParams.get("mode") || "architecture";
      const mode = (rawMode === "focus" || rawMode === "full" ? rawMode : "architecture") as
        | "focus"
        | "architecture"
        | "full";
      const kindFilter = reqUrl.searchParams.get("kind") || undefined;
      ensureIndexed();
      return sendJson(res, 200, getSnapshot(sinceSeq, maxNodes, mode, kindFilter));
    }

    if (req.method === "GET" && pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify(getSnapshot(0, 80))}\n\n`);
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/action") {
      const body = await readJsonBody(req);
      const action = String(body.action || "");
      if (action === "reindex") {
        const result = db.indexWorkspace(Boolean(body.force));
        lastDbSignature = getDbFileSignature();
        const snap = getSnapshot(0, 220, "architecture");
        broadcast(snap);
        return sendJson(res, 200, { ok: true, result, snapshot: snap });
      }
      if (action === "reset") {
        db.resetSessionStatuses();
        lastDbSignature = getDbFileSignature();
        const snap = getSnapshot(0, 220, "architecture");
        broadcast(snap);
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }
      if (action === "inspect_file" && typeof body.file === "string") {
        const rel = path.isAbsolute(body.file)
          ? path.relative(activeWorkspace, body.file).replace(/\\/g, "/")
          : body.file.replace(/\\/g, "/");
        if (!shouldIgnoreRelPath(rel)) {
          const isEdit = Boolean(body.editing);
          db.setFileStatus(rel, isEdit ? "editing" : "inspecting");
          db.recordEvent({
            action: isEdit ? "edit" : "inspect",
            file: rel,
            label: `${isEdit ? "Editing" : "Inspecting"} ${rel}`,
            status: isEdit ? "editing" : "inspecting",
          });
          lastDbSignature = getDbFileSignature();
          broadcast(getSnapshot(0, 220, "focus"));
        }
        return sendJson(res, 200, { ok: true });
      }
      if (action === "switch_workspace" && typeof body.workspace === "string") {
        const r = switchWorkspace(body.workspace.trim());
        if (!r.ok) return sendJson(res, 400, r);
        return sendJson(res, 200, { ok: true, snapshot: getSnapshot(0, 220, "architecture") });
      }
      return sendJson(res, 400, { ok: false, error: "Unknown action" });
    }

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const uiPath = resolveUiPath();
      const html = fs.readFileSync(uiPath, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  const startPort = opts.port ?? 4177;
  let boundPort = startPort;

  await new Promise<void>((resolve, reject) => {
    const tryListen = (p: number) => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE" && p < startPort + 15) {
          tryListen(p + 1);
        } else {
          reject(err);
        }
      });
      server.listen(p, "127.0.0.1", () => {
        boundPort = p;
        resolve();
      });
    };
    tryListen(startPort);
  });

  const url = `http://127.0.0.1:${boundPort}`;
  if (opts.openBrowser) {
    openUrlInBrowser(url);
  }

  return {
    url,
    port: boundPort,
    get workspace() {
      return activeWorkspace;
    },
    close: () => {
      clearInterval(dbPollTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (fileWatcher) try { fileWatcher.close(); } catch {}
      for (const res of sseClients) try { res.end(); } catch {}
      sseClients.clear();
      try { server.close(); } catch {}
      try { db.close(); } catch {}
    },
  };
}
