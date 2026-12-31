import type { LanguageId } from "./languages.js";

export type SymbolKind =
  | "file"
  | "function"
  | "method"
  | "class"
  | "interface"
  | "struct"
  | "enum"
  | "trait"
  | "type"
  | "route"
  | "model"
  | "table"
  | "component";

export type EdgeKind =
  | "calls"
  | "imports"
  | "inherits"
  | "tests"
  | "queries"
  | "exposes"
  | "uses_type";

export type Confidence = "exact" | "inferred";

export type ActivityStatus =
  | "idle"
  | "inspecting"
  | "editing"
  | "verified"
  | "impacted"
  | "duplicate";

export interface SymbolNode {
  id: string;
  name: string;
  kind: SymbolKind;
  language: LanguageId;
  file: string;
  line: number;
  endLine: number;
  signature: string;
  exported: boolean;
  isTest: boolean;
  structuralHash: string;
  tokenKeywords: string;
  parentName?: string;
}

export interface RawRelation {
  sourceName: string;
  sourceFile: string;
  targetName: string;
  kind: EdgeKind;
  confidence: Confidence;
  line: number;
  /** Resolved owning class/type name when known (e.g. from $var = new Class() or Class::method()) */
  targetOwner?: string;
}

export interface GraphEdge {
  sourceId: string;
  targetId: string;
  kind: EdgeKind;
  confidence: Confidence;
  line: number;
}

export interface LiveEvent {
  seq: number;
  ts: number;
  action: "index" | "inspect" | "edit" | "verify" | "duplicate" | "impact" | "reset";
  symbolId?: string;
  file?: string;
  label: string;
  status: ActivityStatus;
}

export interface FileIndexRecord {
  path: string;
  mtimeMs: number;
  size: number;
  language: LanguageId;
  hash: string;
}

export interface WorkspaceStats {
  workspace: string;
  totalFiles: number;
  totalSymbols: number;
  totalEdges: number;
  languages: Record<string, number>;
  lastIndexedAt: number;
}
