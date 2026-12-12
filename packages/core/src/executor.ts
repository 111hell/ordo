import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeSourceRelPath,
  assertSafeSubdirInDir,
  classifyFileKind,
  isPathInside,
  isPlainTextReadable,
  sanitizeFileName,
  sanitizeSubdir,
  supportsThumbnail,
  validateTargetDir,
} from './guard.js';
import { moveToMacTrash } from './macHelper.js';
import { inspectFileNameSensitivity, sanitizeContentWithSensitivity } from './sensitivity.js';
import type { OrdoStore } from './store.js';
import type {
  ArchiveIndexEntry,
  PlanItem,
  PlanItemInput,
  RunErrorRecord,
  RunOpRecord,
  RunRecord,
  OrdoPlan,
} from './types.js';

function makeId(prefix: string): string {
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}_${ts}_${rand}`;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

// A same-volume rename preserves the file ID, even across in-place edits.
async function moveIdentity(file: string): Promise<string | undefined> {
  const stat = await fs.lstat(file, { bigint: true });
  return stat.ino === 0n ? undefined : `${stat.dev}:${stat.ino}`;
}

async function isCaseOnlySameFile(desiredPath: string, sourcePath: string): Promise<boolean> {
  const absDesired = path.resolve(desiredPath);
  const absSource = path.resolve(sourcePath);
  if (absDesired === absSource) return false;
  if (
    path.dirname(absDesired) !== path.dirname(absSource) ||
    path.basename(absDesired).toLowerCase() !== path.basename(absSource).toLowerCase()
  ) {
    return false;
  }
  try {
    const [stSrc, stDst] = await Promise.all([fs.lstat(absSource), fs.lstat(absDesired)]);
    return stSrc.dev === stDst.dev && stSrc.ino === stDst.ino && (stSrc.ino !== 0 || process.platform === 'win32');
  } catch {
    return false;
  }
}

async function renameSafely(sourcePath: string, desiredPath: string): Promise<string> {
  if (await isCaseOnlySameFile(desiredPath, sourcePath)) {
    const tmpPath = path.join(
      path.dirname(sourcePath),
      `.ordo_case_${crypto.randomBytes(4).toString('hex')}.tmp`,
    );
    await fs.rename(sourcePath, tmpPath);
    try {
      await fs.rename(tmpPath, desiredPath);
    } catch (err) {
      await fs.rename(tmpPath, sourcePath).catch(() => {});
      throw err;
    }
    return desiredPath;
  }
  const finalDest = await resolveNonConflictingPath(desiredPath, sourcePath);
  await fs.rename(sourcePath, finalDest);
  return finalDest;
}

async function peekTextHead(filePath: string): Promise<string | undefined> {
  try {
    const handle = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(4096);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString('utf8').replace(/\s+/g, ' ').trim() || undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function resolveNonConflictingPath(desiredPath: string, sourcePath: string): Promise<string> {
  if (path.resolve(desiredPath) === path.resolve(sourcePath)) {
    return desiredPath;
  }
  if (!(await pathExists(desiredPath))) {
    return desiredPath;
  }
  const dir = path.dirname(desiredPath);
  const ext = path.extname(desiredPath);
  const stem = path.basename(desiredPath, ext);
  for (let i = 1; i < 1000; i++) {
    const candidate = path.join(dir, `${stem}_${i}${ext}`);
    if (!(await pathExists(candidate))) {
      return candidate;
    }
  }
  return path.join(dir, `${stem}_${crypto.randomBytes(3).toString('hex')}${ext}`);
}

export async function createPlan(
  store: OrdoStore,
  inputTargetDir: string,
  summary: string,
  rawItems: PlanItemInput[],
  options?: { enforceAllowlist?: boolean },
): Promise<OrdoPlan> {
  const settings = await store.getSettings();
  const targetDir = await validateTargetDir(inputTargetDir, {
    allowedDirs: settings.allowedDirs,
    enforceAllowlist: options?.enforceAllowlist ?? true,
  });
  const latestScan = await store.getLatestScan(targetDir);
  const scanByRel = new Map(latestScan?.items.map((item) => [item.relativePath, item]) ?? []);

  const planItems: PlanItem[] = [];
  const seenSources = new Set<string>();

  for (const raw of rawItems) {
    const cleanRel = raw.sourceRelPath.trim().replace(/^\.\/+/, '');
    let realSourcePath: string;
    try {
      realSourcePath = await assertSafeSourceRelPath(targetDir, cleanRel);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('安全拦截') || msg.startsWith('源文件路径越界')) {
        throw err;
      }
      continue;
    }
    const sourceAbsPath = realSourcePath;
    if (seenSources.has(realSourcePath)) continue;
    seenSources.add(realSourcePath);

    const scanned = scanByRel.get(cleanRel);
    const knownSens = latestScan?.knownSensitive?.[cleanRel];
    let sizeBytes = scanned?.sizeBytes ?? 0;
    let mtimeIso = scanned?.mtimeIso ?? new Date().toISOString();
    let kind = scanned?.kind ?? classifyFileKind(path.extname(cleanRel));

    if (!scanned) {
      try {
        const st = await fs.stat(sourceAbsPath);
        if (!st.isFile()) continue;
        sizeBytes = st.size;
        mtimeIso = st.mtime.toISOString();
      } catch {
        continue;
      }
    }

    const originalName = path.basename(sourceAbsPath);
    let nameSens: { sensitive: boolean; level?: 'high' | 'medium'; reasons: string[] };
    if (scanned?.sensitive) {
      nameSens = { sensitive: true, level: scanned.sensitiveLevel, reasons: scanned.sensitiveReasons ?? [] };
    } else if (knownSens) {
      nameSens = { sensitive: true, level: knownSens.level, reasons: knownSens.reasons };
    } else {
      const byName = inspectFileNameSensitivity(originalName);
      if (!byName.sensitive && raw.action === 'trash' && isPlainTextReadable(path.extname(originalName)) && sizeBytes > 0 && sizeBytes <= 512 * 1024) {
        const head = await peekTextHead(sourceAbsPath);
        const contentCheck = sanitizeContentWithSensitivity(originalName, head);
        nameSens = { sensitive: contentCheck.sensitive, level: contentCheck.level, reasons: contentCheck.reasons };
      } else {
        nameSens = byName;
      }
    }

    // Hard safety guardrail: never auto-trash high-sensitivity credential files, and default unchecked
    let effectiveAction = raw.action;
    let effectiveEnabled = raw.enabled ?? raw.action !== 'keep';
    let effectiveReason = raw.reason.trim() || '智能分类';
    if (nameSens.sensitive && nameSens.level === 'high') {
      if (effectiveAction === 'trash') {
        effectiveAction = 'keep';
        effectiveReason = `🛡️ 高危凭据自动保护（禁止默认清理）：${effectiveReason}`;
      }
      effectiveEnabled = false;
    }

    const targetSubdir = effectiveAction === 'move' ? sanitizeSubdir(raw.targetSubdir) : '';
    if (effectiveAction === 'move' && targetSubdir) {
      await assertSafeSubdirInDir(targetDir, targetSubdir);
    }
    const targetName =
      effectiveAction === 'move' ? sanitizeFileName(raw.targetName, originalName) : originalName;

    planItems.push({
      itemId: `p${planItems.length + 1}`,
      sourceRelPath: path.relative(targetDir, sourceAbsPath),
      sourceAbsPath,
      sizeBytes,
      mtimeIso,
      kind,
      supportsThumbnail: scanned?.supportsThumbnail ?? supportsThumbnail(kind),
      snippet: scanned?.snippet,
      hints: scanned?.hints ?? (nameSens.sensitive ? [nameSens.level === 'high' ? 'sensitive' : 'sensitive-pii'] : []),
      action: effectiveAction,
      targetSubdir,
      targetName,
      reason: effectiveReason,
      enabled: effectiveEnabled,
      sensitive: nameSens.sensitive || undefined,
      sensitiveLevel: nameSens.level,
      sensitiveReasons: nameSens.reasons.length > 0 ? nameSens.reasons : undefined,
    });
  }

  const now = new Date().toISOString();
  const plan: OrdoPlan = {
    planId: makeId('plan'),
    targetDir,
    summary: summary.trim() || `原地整理 ${path.basename(targetDir)}`,
    createdAt: now,
    updatedAt: now,
    status: 'draft',
    batchMeta: latestScan
      ? {
          totalFiles: latestScan.totalFiles,
          offset: latestScan.offset,
          hasMore: latestScan.hasMore,
          nextOffset: latestScan.nextOffset,
          remainingFiles: latestScan.remainingFiles,
        }
      : undefined,
    items: planItems,
  };

  await store.savePlan(plan);
  return plan;
}

export interface UpdatePlanItemPatch {
  enabled?: boolean;
  action?: 'move' | 'trash' | 'keep';
  targetSubdir?: string;
  targetName?: string;
}

export async function updatePlanItem(
  store: OrdoStore,
  planId: string,
  itemId: string,
  patch: UpdatePlanItemPatch,
): Promise<OrdoPlan> {
  const plan = await store.getPlan(planId);
  if (!plan) {
    throw new Error(`找不到整理计划: ${planId}`);
  }
  if (plan.status === 'applied') {
    throw new Error('该计划已执行，不能直接修改（如需重来可先一键撤回）');
  }

  const [item, duplicate] = plan.items.filter((it) => it.itemId === itemId);
  if (duplicate) {
    throw new Error(`计划项编号重复，请重新生成整理计划: ${itemId}`);
  }
  if (!item) {
    throw new Error(`找不到计划项: ${itemId}`);
  }

  if (typeof patch.enabled === 'boolean') item.enabled = patch.enabled;
  if (patch.action) {
    item.action = patch.action;
    if (patch.action === 'keep') {
      item.enabled = false;
    } else if (patch.enabled === undefined) {
      item.enabled = true;
    }
  }
  if (typeof patch.targetSubdir === 'string') {
    const cleanDir = sanitizeSubdir(patch.targetSubdir);
    if (cleanDir) {
      await assertSafeSubdirInDir(plan.targetDir, cleanDir);
    }
    item.targetSubdir = cleanDir;
  }
  if (typeof patch.targetName === 'string') {
    item.targetName = sanitizeFileName(patch.targetName, path.basename(item.sourceAbsPath));
  }

  plan.updatedAt = new Date().toISOString();
  await store.savePlan(plan);
  return plan;
}

export async function applyPlan(store: OrdoStore, planId: string): Promise<RunRecord> {
  const plan = await store.getPlan(planId);
  if (!plan) {
    throw new Error(`找不到整理计划: ${planId}`);
  }
  if (plan.status === 'applied') {
    throw new Error(`该计划已于之前执行过 (runId: ${plan.appliedRunId})`);
  }

  const settings = await store.getSettings();
  const targetDir = await validateTargetDir(plan.targetDir, {
    allowedDirs: settings.allowedDirs,
    enforceAllowlist: true,
  });
  const runId = makeId('run');
  const createdDirsSet = new Set<string>();
  const operations: RunOpRecord[] = [];
  const errors: RunErrorRecord[] = [];

  const realTargetDir = await fs.realpath(targetDir);
  const activeItems = plan.items.filter((it) => it.enabled && it.action !== 'keep');
  const moveItems = activeItems.filter((it) => it.action === 'move');
  const trashItems = activeItems.filter((it) => it.action === 'trash');

  let persisted = false;
  const persistRun = async () => {
    if (persisted) return null;
    persisted = true;
    const appliedAt = new Date().toISOString();
    const run: RunRecord = {
      runId,
      planId: plan.planId,
      targetDir: realTargetDir,
      appliedAt,
      status: 'applied',
      createdDirs: Array.from(createdDirsSet),
      operations,
      errors,
    };

    await store.saveRun(run);

    plan.status = 'applied';
    plan.appliedRunId = runId;
    plan.updatedAt = appliedAt;
    await store.savePlan(plan);

    const historyEntries: ArchiveIndexEntry[] = operations.map((op) => ({
      runId,
      targetDir: realTargetDir,
      appliedAt,
      action: op.action,
      originalName: op.originalName,
      fromAbsPath: op.fromAbsPath,
      toAbsPath: op.toAbsPath,
      snippet: op.snippet,
      reason: op.reason,
      undone: false,
    }));
    await store.appendHistory(historyEntries);
    return run;
  };

  try {
    // 1. Execute in-place moves/renames
    for (const item of moveItems) {
      let realSourcePath: string;
      try {
        realSourcePath = await assertSafeSourceRelPath(realTargetDir, item.sourceRelPath);
      } catch (err) {
        errors.push({
          itemId: item.itemId,
          sourceAbsPath: item.sourceAbsPath,
          error: err instanceof Error ? err.message : '源文件校验失败',
        });
        continue;
      }

      const cleanSubdir = sanitizeSubdir(item.targetSubdir);
      const cleanName = sanitizeFileName(item.targetName, path.basename(realSourcePath));

      try {
        const destDir = await assertSafeSubdirInDir(realTargetDir, cleanSubdir);

        // Track newly created nested directories for clean rollback
        if (destDir !== realTargetDir) {
          const parts = cleanSubdir.split('/').filter(Boolean);
          let cur = realTargetDir;
          for (const part of parts) {
            cur = path.join(cur, part);
            if (!(await pathExists(cur))) {
              await fs.mkdir(cur);
              createdDirsSet.add(cur);
            }
          }
          const realDestDir = await fs.realpath(destDir);
          if (realDestDir !== realTargetDir && !isPathInside(realTargetDir, realDestDir)) {
            throw new Error(`安全拦截：目标目录真实路径越界 (${cleanSubdir})`);
          }
        }

        const desiredDest = path.join(destDir, cleanName);
        if (path.resolve(desiredDest) === path.resolve(realSourcePath)) {
          continue;
        }

        const identity = await moveIdentity(realSourcePath);
        const finalDest = await renameSafely(realSourcePath, desiredDest);
        operations.push({
          itemId: item.itemId,
          moveIdentity: identity,
          action: 'move',
          fromAbsPath: realSourcePath,
          toAbsPath: finalDest,
          originalName: path.basename(realSourcePath),
          snippet: item.snippet,
          reason: item.reason,
        });
      } catch (err) {
        errors.push({
          itemId: item.itemId,
          sourceAbsPath: item.sourceAbsPath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 2. Execute trash actions safely (macOS Trash first, fallback to _待清理/)
    if (trashItems.length > 0) {
      const existingTrashItems: Array<{ item: PlanItem; realSourcePath: string }> = [];
      for (const item of trashItems) {
        try {
          const realSourcePath = await assertSafeSourceRelPath(realTargetDir, item.sourceRelPath);
          existingTrashItems.push({ item, realSourcePath });
        } catch (err) {
          errors.push({
            itemId: item.itemId,
            sourceAbsPath: item.sourceAbsPath,
            error: err instanceof Error ? err.message : '源文件校验失败',
          });
        }
      }

      const trashPaths = existingTrashItems.map((entry) => entry.realSourcePath);
      const nativeResults = await moveToMacTrash(trashPaths);
      const nativeByOrig = new Map(nativeResults?.map((r) => [r.original, r]) ?? []);

      for (const { item, realSourcePath } of existingTrashItems) {
        const nativeRes = nativeByOrig.get(realSourcePath);
        if (nativeRes && nativeRes.trashedPath && !nativeRes.error) {
          operations.push({
            itemId: item.itemId,
            action: 'trash',
            fromAbsPath: realSourcePath,
            toAbsPath: nativeRes.trashedPath,
            originalName: path.basename(realSourcePath),
            snippet: item.snippet,
            reason: item.reason,
          });
          continue;
        }

        // Fallback: move to <targetDir>/_待清理 (never delete permanently)
        try {
          const quarantineDir = await assertSafeSubdirInDir(realTargetDir, '_待清理');
          if (!(await pathExists(quarantineDir))) {
            await fs.mkdir(quarantineDir);
            createdDirsSet.add(quarantineDir);
          }
          const realQuarantine = await fs.realpath(quarantineDir);
          if (!isPathInside(realTargetDir, realQuarantine)) {
            throw new Error('安全拦截：隔离目录 _待清理 真实路径越界');
          }
          const desired = path.join(realQuarantine, path.basename(realSourcePath));
          const identity = await moveIdentity(realSourcePath);
          const finalDest = await renameSafely(realSourcePath, desired);
          operations.push({
            itemId: item.itemId,
            moveIdentity: identity,
            action: 'trash',
            fromAbsPath: realSourcePath,
            toAbsPath: finalDest,
            originalName: path.basename(realSourcePath),
            snippet: item.snippet,
            reason: item.reason,
          });
        } catch (err) {
          errors.push({
            itemId: item.itemId,
            sourceAbsPath: item.sourceAbsPath,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return (await persistRun())!;
  } finally {
    if (!persisted && operations.length > 0) {
      await persistRun().catch(() => {});
    }
  }
}

export interface UndoResult {
  runId: string;
  planId: string;
  restoredCount: number;
  removedDirsCount: number;
  errors: Array<{ from: string; to: string; error: string }>;
}

export async function undoRun(store: OrdoStore, runId: string): Promise<UndoResult> {
  const run = await store.getRun(runId);
  if (!run) {
    throw new Error(`找不到执行记录: ${runId}`);
  }
  if (run.status === 'undone') {
    throw new Error(`该次整理已经撤回过: ${runId}`);
  }

  let restoredCount = 0;
  const errors: Array<{ from: string; to: string; error: string }> = [];
  const remainingOps: RunOpRecord[] = [];

  for (let i = run.operations.length - 1; i >= 0; i--) {
    const op = run.operations[i];
    try {
      const current = await moveIdentity(op.toAbsPath);
      if (op.moveIdentity && current !== op.moveIdentity) {
        throw new Error('当前位置已换成其他文件或文件夹，请放回原件后重试');
      }
      await fs.mkdir(path.dirname(op.fromAbsPath), { recursive: true });
      await renameSafely(op.toAbsPath, op.fromAbsPath);
      restoredCount += 1;
    } catch (err) {
      errors.push({
        from: op.toAbsPath,
        to: op.fromAbsPath,
        error: (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? '当前位置已找不到该文件（可能已被手动移动或清空废纸篓）'
          : err instanceof Error ? err.message : String(err),
      });
      remainingOps.unshift(op);
    }
  }

  // Remove newly created directories (deepest first) if now empty
  let removedDirsCount = 0;
  const sortedDirs = [...run.createdDirs].sort((a, b) => b.length - a.length);
  const remainingDirs: string[] = [];
  for (const dir of sortedDirs) {
    try {
      const entries = await fs.readdir(dir);
      if (entries.length === 0) {
        await fs.rmdir(dir);
        removedDirsCount += 1;
      } else {
        remainingDirs.push(dir);
      }
    } catch {
      // ignore missing dirs
    }
  }

  const now = new Date().toISOString();
  if (errors.length === 0) {
    run.status = 'undone';
    run.undoneAt = now;
    run.createdDirs = [];
    await store.saveRun(run);
    await store.markHistoryUndone(runId);

    const plan = await store.getPlan(run.planId);
    if (plan) {
      plan.status = 'undone';
      plan.updatedAt = now;
      await store.savePlan(plan);
    }
  } else {
    // Keep run retryable with only the un-restored operations left
    run.operations = remainingOps;
    run.createdDirs = remainingDirs;
    await store.saveRun(run);
  }

  return {
    runId,
    planId: run.planId,
    restoredCount,
    removedDirsCount,
    errors,
  };
}
