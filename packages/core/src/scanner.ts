import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  classifyFileKind,
  detectProtectedDirectory,
  isInProgressOrPlaceholderFile,
  isNoisyFileName,
  isPlainTextReadable,
  supportsThumbnail,
  validateTargetDir,
} from './guard.js';
import { extractMediaBatch, type NativeExtractInput } from './macHelper.js';
import { inspectFileNameSensitivity, sanitizeContentWithSensitivity } from './sensitivity.js';
import type { PrivacyMode, ProtectedDirInfo, ScannedItem, ScanResult } from './types.js';

export interface ScanOptions {
  offset?: number;
  maxFiles?: number;
  sortBy?: 'mtime' | 'size' | 'name';
  enableOcr?: boolean;
  maxOcrFiles?: number;
  privacyMode?: PrivacyMode;
  allowedDirs?: string[];
  enforceAllowlist?: boolean;
}

const MAX_HASH_SIZE_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_READ_BYTES = 512 * 1024;
const OLD_INSTALLER_DAYS = 14;

async function computeSha256(filePath: string): Promise<string | undefined> {
  try {
    const buf = await fs.readFile(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return undefined;
  }
}

async function readTextSnippet(filePath: string, maxChars = 420): Promise<string | undefined> {
  try {
    const handle = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(4096);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      const text = buf.subarray(0, bytesRead).toString('utf8').replace(/\s+/g, ' ').trim();
      if (!text) return undefined;
      return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

function compactSnippet(raw: string | undefined, maxChars = 360): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

export async function scanFolder(inputPath: string, options: ScanOptions = {}): Promise<ScanResult> {
  const targetDir = await validateTargetDir(inputPath, {
    allowedDirs: options.allowedDirs,
    enforceAllowlist: options.enforceAllowlist,
  });
  const privacyMode: PrivacyMode = options.privacyMode === 'strict' ? 'strict' : 'standard';
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? 100, 300));
  const sortBy = options.sortBy ?? 'mtime';
  const enableOcr = privacyMode === 'strict' ? false : (options.enableOcr ?? true);
  const maxOcrFiles = Math.max(0, Math.min(options.maxOcrFiles ?? 50, 200));

  const entries = await fs.readdir(targetDir, { withFileTypes: true });
  const existingSubdirs: string[] = [];
  const protectedDirs: ProtectedDirInfo[] = [];
  let skippedHiddenCount = 0;
  let skippedInProgressCount = 0;
  let skippedSymlinkCount = 0;

  interface RawFileEntry {
    name: string;
    relPath: string;
    absPath: string;
  }
  const rawFiles: RawFileEntry[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      skippedHiddenCount += 1;
      continue;
    }
    if (entry.isSymbolicLink()) {
      skippedSymlinkCount += 1;
      continue;
    }
    const absPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      const protectedInfo = await detectProtectedDirectory(absPath, entry.name);
      if (protectedInfo) {
        protectedDirs.push(protectedInfo);
      } else if (entry.name !== '_待清理') {
        existingSubdirs.push(entry.name);
      }
      continue;
    }
    if (entry.isFile()) {
      if (isInProgressOrPlaceholderFile(entry.name)) {
        skippedInProgressCount += 1;
        continue;
      }
      rawFiles.push({
        name: entry.name,
        relPath: entry.name,
        absPath,
      });
    }
  }

  const nowMs = Date.now();
  const statItems: Array<{ raw: RawFileEntry; size: number; mtimeMs: number }> = [];
  for (const raw of rawFiles) {
    try {
      const st = await fs.lstat(raw.absPath);
      if (st.isSymbolicLink()) {
        skippedSymlinkCount += 1;
        continue;
      }
      if (!st.isFile()) continue;
      statItems.push({ raw, size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // skip unreadable
    }
  }

  if (sortBy === 'size') {
    statItems.sort((a, b) => b.size - a.size || b.mtimeMs - a.mtimeMs);
  } else if (sortBy === 'name') {
    statItems.sort((a, b) => a.raw.name.localeCompare(b.raw.name, 'zh-Hans'));
  } else {
    statItems.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }
  const totalFiles = statItems.length;
  const selected = statItems.slice(offset, offset + maxFiles);
  const endIndex = offset + selected.length;
  const remainingFiles = Math.max(0, totalFiles - endIndex);
  const hasMore = remainingFiles > 0;
  const nextOffset = hasMore ? endIndex : null;
  const truncated = hasMore;

  const items: ScannedItem[] = [];
  const hashGroups = new Map<string, ScannedItem[]>();
  const mediaToExtract: NativeExtractInput[] = [];

  for (let i = 0; i < selected.length; i++) {
    const { raw, size, mtimeMs } = selected[i];
    const ext = path.extname(raw.name);
    const kind = classifyFileKind(ext);
    const ageDays = Math.max(0, Math.floor((nowMs - mtimeMs) / (1000 * 60 * 60 * 24)));
    const hints: string[] = [];

    if (size === 0) hints.push('empty-file');
    if (isNoisyFileName(raw.name)) hints.push('noisy-name');
    if (kind === 'installer' && ageDays >= OLD_INSTALLER_DAYS) {
      hints.push('old-installer');
    }

    let sha256: string | undefined;
    if (size > 0 && size <= MAX_HASH_SIZE_BYTES) {
      sha256 = await computeSha256(raw.absPath);
    }

    const nameSens = inspectFileNameSensitivity(raw.name);
    let snippet: string | undefined;
    let sensitive = nameSens.sensitive || undefined;
    let sensitiveLevel = nameSens.level;
    let sensitiveReasons = nameSens.reasons.length > 0 ? [...nameSens.reasons] : undefined;

    if (privacyMode === 'strict') {
      // Strict metadata-only mode: never read or transmit file contents
      if (nameSens.sensitive) {
        hints.push(nameSens.level === 'high' ? 'sensitive' : 'sensitive-pii');
      }
      hints.push('metadata-only');
    } else if (nameSens.skipContentRead) {
      snippet = `[本地隐私守卫已拦截：${nameSens.reasons[0]}，正文未传给模型]`;
      hints.push('sensitive');
    } else if (isPlainTextReadable(ext) && size > 0 && size <= MAX_TEXT_READ_BYTES) {
      const rawText = await readTextSnippet(raw.absPath, 1600);
      const checked = sanitizeContentWithSensitivity(raw.name, rawText);
      if (checked.sensitive) {
        sensitive = true;
        sensitiveLevel = checked.level;
        sensitiveReasons = checked.reasons;
        hints.push(checked.level === 'high' ? 'sensitive' : 'sensitive-pii');
      }
      snippet = checked.blockContent ? checked.safeSnippet : compactSnippet(checked.safeSnippet);
      if (snippet && !checked.blockContent) hints.push('text-snippet');
    } else if (nameSens.sensitive) {
      hints.push(nameSens.level === 'high' ? 'sensitive' : 'sensitive-pii');
    }

    const item: ScannedItem = {
      id: `f${i + 1}`,
      name: raw.name,
      ext,
      relativePath: raw.relPath,
      absolutePath: raw.absPath,
      sizeBytes: size,
      mtimeIso: new Date(mtimeMs).toISOString(),
      ageDays,
      kind,
      sha256,
      snippet,
      hints,
      supportsThumbnail: supportsThumbnail(kind),
      sensitive,
      sensitiveLevel,
      sensitiveReasons,
    };

    items.push(item);

    if (sha256) {
      const list = hashGroups.get(sha256) ?? [];
      list.push(item);
      hashGroups.set(sha256, list);
    }

    if (
      enableOcr &&
      !nameSens.skipContentRead &&
      (kind === 'image' || kind === 'pdf') &&
      mediaToExtract.length < maxOcrFiles
    ) {
      mediaToExtract.push({ path: raw.absPath, kind });
    }
  }

  for (const group of hashGroups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => {
      const tDiff = Date.parse(a.mtimeIso) - Date.parse(b.mtimeIso);
      if (tDiff !== 0) return tDiff;
      return a.name.length - b.name.length;
    });
    const canonical = sorted[0];
    for (let j = 1; j < sorted.length; j++) {
      sorted[j].duplicateOf = canonical.relativePath;
      sorted[j].hints.push('duplicate');
    }
  }

  if (mediaToExtract.length > 0) {
    const extracted = await extractMediaBatch(mediaToExtract);
    for (const item of items) {
      const info = extracted.get(item.absolutePath);
      if (!info) continue;
      if (info.width) item.width = info.width;
      if (info.height) item.height = info.height;
      if (info.pageCount) item.pageCount = info.pageCount;
      if (info.ocrUsed) item.ocrUsed = true;
      const checked = sanitizeContentWithSensitivity(item.name, info.text);
      if (checked.sensitive) {
        item.sensitive = true;
        item.sensitiveLevel = checked.level;
        item.sensitiveReasons = checked.reasons;
        const tag = checked.level === 'high' ? 'sensitive' : 'sensitive-pii';
        if (!item.hints.includes(tag)) item.hints.push(tag);
      }
      const snip = checked.blockContent ? checked.safeSnippet : compactSnippet(checked.safeSnippet);
      if (snip) {
        item.snippet = snip;
        if (!checked.blockContent) {
          item.hints.push(info.ocrUsed ? 'ocr-extracted' : 'pdf-text');
        }
      } else if (item.kind === 'image' && info.ocrUsed) {
        item.hints.push('no-text-image');
      }
    }
  }

  const sensitiveCount = items.filter((it) => it.sensitive).length;
  existingSubdirs.sort((a, b) => a.localeCompare(b, 'zh-Hans'));

  return {
    targetDir,
    scannedAt: new Date().toISOString(),
    privacyMode,
    existingSubdirs,
    protectedDirs,
    skippedHiddenCount,
    skippedInProgressCount,
    skippedSymlinkCount,
    sensitiveCount,
    totalFiles,
    offset,
    limit: maxFiles,
    hasMore,
    nextOffset,
    remainingFiles,
    truncated,
    items,
  };
}
