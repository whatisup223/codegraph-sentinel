import { execFileSync } from "node:child_process";

export interface GitFixEntry {
  hash: string;
  date: string;
  author: string;
  subject: string;
  isFix: boolean;
}

const FIX_RE = /\b(fix|fixed|bug|hotfix|patch|regression|revert|resolve|error|crash|prevent|guard|vuln|security)\b/i;

export function getRecentFixes(
  workspace: string,
  target: { file?: string; symbol?: string; limit?: number },
): { isGitRepo: boolean; commits: GitFixEntry[]; warning?: string } {
  const limit = Math.min(Math.max(target.limit ?? 12, 1), 30);

  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: workspace,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
  } catch {
    return { isGitRepo: false, commits: [] };
  }

  const args = [
    "log",
    `-${limit}`,
    "--date=short",
    "--pretty=format:%h%x09%ad%x09%an%x09%s",
  ];

  if (target.symbol && target.symbol.length >= 2) {
    args.push("-S", target.symbol);
  }
  if (target.file) {
    args.push("--", target.file);
  }

  let output = "";
  try {
    output = execFileSync("git", args, {
      cwd: workspace,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
  } catch {
    return { isGitRepo: true, commits: [] };
  }

  if (!output) {
    return { isGitRepo: true, commits: [] };
  }

  const commits: GitFixEntry[] = output
    .split(/\r?\n/)
    .map((line) => {
      const [hash = "", date = "", author = "", subject = ""] = line.split("\t");
      return {
        hash,
        date,
        author,
        subject,
        isFix: FIX_RE.test(subject),
      };
    })
    .filter((c) => c.hash);

  const fixCount = commits.filter((c) => c.isFix).length;
  const warning =
    fixCount > 0
      ? `Found ${fixCount} prior fix commit(s) touching this area. Review before modifying to avoid regressions or duplicate fixes.`
      : undefined;

  return { isGitRepo: true, commits, warning };
}

export interface GitChangedFile {
  file: string;
  status: string;
}

export function getGitChangedFiles(workspace: string): {
  isGitRepo: boolean;
  files: GitChangedFile[];
} {
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: workspace,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
  } catch {
    return { isGitRepo: false, files: [] };
  }

  let output = "";
  try {
    output = execFileSync("git", ["status", "--porcelain"], {
      cwd: workspace,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
  } catch {
    return { isGitRepo: true, files: [] };
  }

  const files: GitChangedFile[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const status = rawLine.slice(0, 2).trim() || "M";
    let file = rawLine.slice(3).trim();
    if (file.includes(" -> ")) {
      file = file.split(" -> ").pop()!.trim();
    }
    file = file.replace(/^"|"$/g, "").replace(/\\/g, "/");
    if (file) files.push({ file, status });
  }
  return { isGitRepo: true, files };
}
