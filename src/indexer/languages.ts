import type { EdgeKind } from "./types.js";

export type LanguageId =
  | "typescript"
  | "javascript"
  | "python"
  | "go"
  | "rust"
  | "java"
  | "kotlin"
  | "php"
  | "csharp"
  | "c"
  | "cpp"
  | "ruby"
  | "swift"
  | "dart"
  | "sql"
  | "graphql"
  | "prisma"
  | "shell";

export interface LanguageConfig {
  id: LanguageId;
  extensions: string[];
  /** Line comment prefixes */
  lineComments: string[];
  /** Supports block comments /* ... *\/ */
  blockComments: boolean;
  /** File path hints that identify tests */
  testFilePatterns: RegExp[];
}

export const LANGUAGES: LanguageConfig[] = [
  {
    id: "typescript",
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/\.test\.[cm]?tsx?$/i, /\.spec\.[cm]?tsx?$/i, /__tests__\//i],
  },
  {
    id: "javascript",
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/\.test\.[cm]?jsx?$/i, /\.spec\.[cm]?jsx?$/i, /__tests__\//i],
  },
  {
    id: "python",
    extensions: [".py", ".pyi"],
    lineComments: ["#"],
    blockComments: false,
    testFilePatterns: [/(^|\/)test_[^/]+\.py$/i, /_test\.py$/i, /\/tests?\//i],
  },
  {
    id: "go",
    extensions: [".go"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/_test\.go$/i],
  },
  {
    id: "rust",
    extensions: [".rs"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/\/tests?\//i, /_test\.rs$/i],
  },
  {
    id: "java",
    extensions: [".java"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/Test\.java$/i, /Tests\.java$/i, /\/src\/test\//i],
  },
  {
    id: "kotlin",
    extensions: [".kt", ".kts"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/Test\.kt$/i, /Spec\.kt$/i, /\/src\/test\//i],
  },
  {
    id: "php",
    extensions: [".php", ".phtml"],
    lineComments: ["//", "#"],
    blockComments: true,
    testFilePatterns: [/Test\.php$/i, /\/tests?\//i],
  },
  {
    id: "csharp",
    extensions: [".cs"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/Tests?\.cs$/i, /\.Tests?\//i],
  },
  {
    id: "c",
    extensions: [".c", ".h"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/(^|\/)test_[^/]+\.[ch]$/i, /_test\.[ch]$/i],
  },
  {
    id: "cpp",
    extensions: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/(^|\/)test_[^/]+\.(cpp|cc|cxx)$/i, /_test\.(cpp|cc|cxx)$/i],
  },
  {
    id: "ruby",
    extensions: [".rb", ".rake"],
    lineComments: ["#"],
    blockComments: false,
    testFilePatterns: [/_spec\.rb$/i, /_test\.rb$/i, /\/spec\//i],
  },
  {
    id: "swift",
    extensions: [".swift"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/Tests?\.swift$/i, /\/Tests\//i],
  },
  {
    id: "dart",
    extensions: [".dart"],
    lineComments: ["//"],
    blockComments: true,
    testFilePatterns: [/_test\.dart$/i, /\/test\//i],
  },
  {
    id: "sql",
    extensions: [".sql"],
    lineComments: ["--"],
    blockComments: true,
    testFilePatterns: [/\/tests?\//i],
  },
  {
    id: "graphql",
    extensions: [".graphql", ".gql"],
    lineComments: ["#"],
    blockComments: false,
    testFilePatterns: [],
  },
  {
    id: "prisma",
    extensions: [".prisma"],
    lineComments: ["//"],
    blockComments: false,
    testFilePatterns: [],
  },
  {
    id: "shell",
    extensions: [".sh", ".bash", ".zsh"],
    lineComments: ["#"],
    blockComments: false,
    testFilePatterns: [/\.bats$/i, /_test\.sh$/i],
  },
];

const EXT_MAP = new Map<string, LanguageConfig>();
for (const lang of LANGUAGES) {
  for (const ext of lang.extensions) {
    EXT_MAP.set(ext.toLowerCase(), lang);
  }
}

export function detectLanguage(filePath: string): LanguageConfig | null {
  const normalized = filePath.replace(/\\/g, "/");
  const lastDot = normalized.lastIndexOf(".");
  if (lastDot === -1) return null;
  const ext = normalized.slice(lastDot).toLowerCase();
  return EXT_MAP.get(ext) ?? null;
}

export function isTestFile(filePath: string, lang: LanguageConfig): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return lang.testFilePatterns.some((re) => re.test(normalized));
}

export const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".output",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
  "bin",
  "obj",
  ".idea",
  ".vscode",
  ".codegraph",
  ".gitnexus",
]);

export const MAX_FILE_SIZE_BYTES = 512 * 1024; // 512 KB

export const COMMON_EDGE_LABELS: Record<EdgeKind, { en: string; ar: string }> = {
  calls: { en: "Calls", ar: "يستدعي" },
  imports: { en: "Imports", ar: "يستورد" },
  inherits: { en: "Inherits / Implements", ar: "يرث / ينفّذ" },
  tests: { en: "Tests", ar: "يختبر" },
  queries: { en: "Queries DB", ar: "يستعلم القاعدة" },
  exposes: { en: "Exposes Route", ar: "يوفّر مسار API" },
  uses_type: { en: "Uses Type", ar: "يستخدم النوع" },
};
