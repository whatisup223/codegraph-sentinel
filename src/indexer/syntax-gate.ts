import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface SyntaxCheckItem {
  file: string;
  ok: boolean;
  checker: string;
  error?: string;
}

/**
 * Runs fast, read-only syntax checks scoped strictly to modified files.
 * Never mutates source files or blocks indefinitely.
 */
export function runScopedSyntaxGate(workspace: string, relFiles: string[]): SyntaxCheckItem[] {
  const results: SyntaxCheckItem[] = [];
  for (const rel of relFiles.slice(0, 20)) {
    const abs = path.join(workspace, rel);
    if (!fs.existsSync(abs)) continue;
    const ext = path.extname(rel).toLowerCase();

    if (ext === ".php") {
      try {
        execFileSync("php", ["-l", abs], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 4000,
        });
        results.push({ file: rel, ok: true, checker: "php -l" });
      } catch (err) {
        const msg = err && typeof err === "object" && "stderr" in err
          ? String((err as { stderr?: Buffer }).stderr || (err as { stdout?: Buffer }).stdout || err)
          : String(err);
        results.push({ file: rel, ok: false, checker: "php -l", error: msg.trim().slice(0, 240) });
      }
    } else if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      try {
        execFileSync(process.execPath, ["--check", abs], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 4000,
        });
        results.push({ file: rel, ok: true, checker: "node --check" });
      } catch (err) {
        const msg = err && typeof err === "object" && "stderr" in err
          ? String((err as { stderr?: Buffer }).stderr || err)
          : String(err);
        results.push({ file: rel, ok: false, checker: "node --check", error: msg.trim().slice(0, 240) });
      }
    } else if (ext === ".py") {
      try {
        execFileSync("python", ["-m", "py_compile", abs], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 4000,
        });
        results.push({ file: rel, ok: true, checker: "py_compile" });
      } catch (err) {
        const msg = err && typeof err === "object" && "stderr" in err
          ? String((err as { stderr?: Buffer }).stderr || err)
          : String(err);
        results.push({ file: rel, ok: false, checker: "py_compile", error: msg.trim().slice(0, 240) });
      }
    }
  }
  return results;
}
