export type FileKind =
  | 'image'
  | 'pdf'
  | 'document'
  | 'archive'
  | 'installer'
  | 'media'
  | 'code'
  | 'other';

export interface ScannedItem {
  id: string;
  name: string;
  ext: string;
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  mtimeIso: string;
  ageDays: number;
  kind: FileKind;
  sha256?: string;
  duplicateOf?: string;
  snippet?: string;
  ocrUsed?: boolean;
  width?: number;
  height?: number;
  pageCount?: number;
  hints: string[];
  supportsThumbnail: boolean;
  sensitive?: boolean;
  sensitiveLevel?: 'high' | 'medium';
  sensitiveReasons?: string[];
}

export interface ProtectedDirInfo {
  name: string;
  reason: string;
}

export type PrivacyMode = 'standard' | 'strict';

export interface OrdoSettings {
  allowedDirs: string[];
  privacyMode: PrivacyMode;
  requireUiApproval: boolean;
  updatedAt: string;
}

export interface ScanResult {
  targetDir: string;
  scannedAt: string;
  privacyMode: PrivacyMode;
  existingSubdirs: string[];
  protectedDirs: ProtectedDirInfo[];
  skippedHiddenCount: number;
  skippedInProgressCount: number;
  skippedSymlinkCount: number;
  sensitiveCount: number;
  totalFiles: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset: number | null;
  remainingFiles: number;
  truncated: boolean;
  /** Accumulated sensitivity findings across paginated batches for this directory */
  knownSensitive?: Record<string, { level: 'high' | 'medium'; reasons: string[] }>;
  items: ScannedItem[];
}

export type PlanAction = 'move' | 'trash' | 'keep';

export interface PlanItemInput {
  sourceRelPath: string;
  action: PlanAction;
  targetSubdir?: string;
  targetName?: string;
  reason: string;
  enabled?: boolean;
}

export interface PlanItem {
  itemId: string;
  sourceRelPath: string;
  sourceAbsPath: string;
  sizeBytes: number;
  mtimeIso: string;
  kind: FileKind;
  supportsThumbnail: boolean;
  snippet?: string;
  hints: string[];
  action: PlanAction;
  targetSubdir: string;
  targetName: string;
  reason: string;
  enabled: boolean;
  sensitive?: boolean;
  sensitiveLevel?: 'high' | 'medium';
  sensitiveReasons?: string[];
}

export interface OrdoPlan {
  planId: string;
  targetDir: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
  status: 'draft' | 'applied' | 'undone';
  appliedRunId?: string;
  batchMeta?: {
    totalFiles: number;
    offset: number;
    hasMore: boolean;
    nextOffset: number | null;
    remainingFiles: number;
  };
  items: PlanItem[];
}

export interface RunOpRecord {
  itemId: string;
  moveIdentity?: string;
  action: 'move' | 'trash';
  fromAbsPath: string;
  toAbsPath: string;
  originalName: string;
  snippet?: string;
  reason: string;
}

export interface RunErrorRecord {
  itemId: string;
  sourceAbsPath: string;
  error: string;
}

export interface RunRecord {
  runId: string;
  planId: string;
  targetDir: string;
  appliedAt: string;
  undoneAt?: string;
  status: 'applied' | 'undone';
  createdDirs: string[];
  operations: RunOpRecord[];
  errors: RunErrorRecord[];
}

export interface ArchiveIndexEntry {
  runId: string;
  targetDir: string;
  appliedAt: string;
  action: 'move' | 'trash';
  originalName: string;
  fromAbsPath: string;
  toAbsPath: string;
  snippet?: string;
  reason: string;
  undone: boolean;
}

export interface ThumbnailResult {
  mimeType: string;
  dataUrl: string;
  width?: number;
  height?: number;
}
