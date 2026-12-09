import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertRealFileInsideDir,
  classifyFileKind,
  isPathInside,
  sanitizeFileName,
  sanitizeSubdir,
  supportsThumbnail,
  validateTargetDir,
} from './guard.js';
import { moveToMacTrash } from './macHelper.js';
import { inspectFileNameSensitivity } from './sensitivity.js';
import type { TidyStore } from './store.js';
import type {
  ArchiveIndexEntry,
  PlanItem,
  PlanItemInput,
  RunErrorRecord,
  RunOpRecord,
  RunRecord,
  TidyPlan,
} from './types.js';

function makeId(prefix: string): string {
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}_${ts}_${rand}`;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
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
  store: TidyStore,
  inputTargetDir: string,
  summary: string,
  rawItems: PlanItemInput[],
  options?: { enforceAllowlist?: boolean },
): Promise<TidyPlan> {
  const settings = await store.getSettings();
  const targetDir = await validateTargetDir(inputTargetDir, {
    allowedDirs: settings.allowedDirs,
    enforceAllowlist: options?.enforceAllowlist ?? true,
  });
  const latestScan = await store.getLatestScan(targetDir);
  const scanByRel = new Map(latestScan?.items.map((item) => [item.relativePath, item]) ?? []);

  const planItems: PlanItem[] = [];
  const seenSources = new Set<string>();

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const cleanRel = raw.sourceRelPath.replace(/^\/+/, '');
    const sourceAbsPath = path.resolve(targetDir, cleanRel);
    if (!isPathInside(targetDir, sourceAbsPath)) {
      throw new Error(`源文件路径越界（必须在目标目录内）: ${raw.sourceRelPath}`);
    }
    let realSourcePath: string;
    try {
      realSourcePath = await assertRealFileInsideDir(targetDir, sourceAbsPath);
    } catch {
      continue;
    }
    if (seenSources.has(realSourcePath)) continue;
    seenSources.add(realSourcePath);

    const scanned = scanByRel.get(cleanRel);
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
    const nameSens = scanned?.sensitive
      ? { sensitive: true, level: scanned.sensitiveLevel, reasons: scanned.sensitiveReasons ?? [] }
      : inspectFileNameSensitivity(originalName);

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
    const targetName =
      effectiveAction === 'move' ? sanitizeFileName(raw.targetName, originalName) : originalName;

    planItems.push({
      itemId: `p${i + 1}`,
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
  const plan: TidyPlan = {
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
  store: TidyStore,
  planId: string,
  itemId: string,
  patch: UpdatePlanItemPatch,
): Promise<TidyPlan> {
  const plan = await store.getPlan(planId);
  if (!plan) {
    throw new Error(`找不到整理计划: ${planId}`);
  }
  if (plan.status === 'applied') {
    throw new Error('该计划已执行，不能直接修改（如需重来可先一键撤回）');
  }

  const item = plan.items.find((it) => it.itemId === itemId);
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
    item.targetSubdir = sanitizeSubdir(patch.targetSubdir);
  }
  if (typeof patch.targetName === 'string') {
    item.targetName = sanitizeFileName(patch.targetName, path.basename(item.sourceAbsPath));
  }

  plan.updatedAt = new Date().toISOString();
  await store.savePlan(plan);
  return plan;
}

export async function applyPlan(store: TidyStore, planId: string): Promise<RunRecord> {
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

  const activeItems = plan.items.filter((it) => it.enabled && it.action !== 'keep');
  const moveItems = activeItems.filter((it) => it.action === 'move');
  const trashItems = activeItems.filter((it) => it.action === 'trash');

  // 1. Execute in-place moves/renames
  for (const item of moveItems) {
    try {
      await assertRealFileInsideDir(targetDir, item.sourceAbsPath);
    } catch (err) {
      errors.push({
        itemId: item.itemId,
        sourceAbsPath: item.sourceAbsPath,
        error: err instanceof Error ? err.message : '源文件校验失败',
      });
      continue;
    }

    const cleanSubdir = sanitizeSubdir(item.targetSubdir);
    const cleanName = sanitizeFileName(item.targetName, path.basename(item.sourceAbsPath));
    const destDir = cleanSubdir ? path.join(targetDir, cleanSubdir) : targetDir;

    if (destDir !== targetDir && !isPathInside(targetDir, destDir)) {
      errors.push({ itemId: item.itemId, sourceAbsPath: item.sourceAbsPath, error: '目标子目录越界' });
      continue;
    }

    // Track newly created nested directories for clean rollback
    if (destDir !== targetDir) {
      const parts = cleanSubdir.split('/');
      let cur = targetDir;
      for (const part of parts) {
        cur = path.join(cur, part);
        if (!(await pathExists(cur))) {
          await fs.mkdir(cur, { recursive: true });
          createdDirsSet.add(cur);
        }
      }
    }

    const desiredDest = path.join(destDir, cleanName);
    if (path.resolve(desiredDest) === path.resolve(item.sourceAbsPath)) {
      continue;
    }

    try {
      const finalDest = await resolveNonConflictingPath(desiredDest, item.sourceAbsPath);
      await fs.rename(item.sourceAbsPath, finalDest);
      operations.push({
        itemId: item.itemId,
        action: 'move',
        fromAbsPath: item.sourceAbsPath,
        toAbsPath: finalDest,
        originalName: path.basename(item.sourceAbsPath),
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
    const existingTrashItems: PlanItem[] = [];
    for (const item of trashItems) {
      try {
        await assertRealFileInsideDir(targetDir, item.sourceAbsPath);
      } catch (err) {
        errors.push({
          itemId: item.itemId,
          sourceAbsPath: item.sourceAbsPath,
          error: err instanceof Error ? err.message : '源文件校验失败',
        });
        continue;
      }
      existingTrashItems.push(item);
    }

    const trashPaths = existingTrashItems.map((it) => it.sourceAbsPath);
    const nativeResults = await moveToMacTrash(trashPaths);
    const nativeByOrig = new Map(nativeResults?.map((r) => [r.original, r]) ?? []);

    for (const item of existingTrashItems) {
      const nativeRes = nativeByOrig.get(item.sourceAbsPath);
      if (nativeRes && nativeRes.trashedPath && !nativeRes.error) {
        operations.push({
          itemId: item.itemId,
          action: 'trash',
          fromAbsPath: item.sourceAbsPath,
          toAbsPath: nativeRes.trashedPath,
          originalName: path.basename(item.sourceAbsPath),
          snippet: item.snippet,
          reason: item.reason,
        });
        continue;
      }

      // Fallback: move to <targetDir>/_待清理 (never delete permanently)
      try {
        const quarantineDir = path.join(targetDir, '_待清理');
        if (!(await pathExists(quarantineDir))) {
          await fs.mkdir(quarantineDir, { recursive: true });
          createdDirsSet.add(quarantineDir);
        }
        const desired = path.join(quarantineDir, path.basename(item.sourceAbsPath));
        const finalDest = await resolveNonConflictingPath(desired, item.sourceAbsPath);
        await fs.rename(item.sourceAbsPath, finalDest);
        operations.push({
          itemId: item.itemId,
          action: 'trash',
          fromAbsPath: item.sourceAbsPath,
          toAbsPath: finalDest,
          originalName: path.basename(item.sourceAbsPath),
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

  const appliedAt = new Date().toISOString();
  const run: RunRecord = {
    runId,
    planId: plan.planId,
    targetDir,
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
    targetDir,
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
}

export interface UndoResult {
  runId: string;
  planId: string;
  restoredCount: number;
  removedDirsCount: number;
  errors: Array<{ from: string; to: string; error: string }>;
}

export async function undoRun(store: TidyStore, runId: string): Promise<UndoResult> {
  const run = await store.getRun(runId);
  if (!run) {
    throw new Error(`找不到执行记录: ${runId}`);
  }
  if (run.status === 'undone') {
    throw new Error(`该次整理已经撤回过: ${runId}`);
  }

  let restoredCount = 0;
  const errors: Array<{ from: string; to: string; error: string }> = [];

  for (let i = run.operations.length - 1; i >= 0; i--) {
    const op = run.operations[i];
    if (!(await pathExists(op.toAbsPath))) {
      errors.push({ from: op.toAbsPath, to: op.fromAbsPath, error: '当前位置已找不到该文件（可能已被手动移动或清空废纸篓）' });
      continue;
    }
    try {
      await fs.mkdir(path.dirname(op.fromAbsPath), { recursive: true });
      const restoreDest = await resolveNonConflictingPath(op.fromAbsPath, op.toAbsPath);
      await fs.rename(op.toAbsPath, restoreDest);
      restoredCount += 1;
    } catch (err) {
      errors.push({
        from: op.toAbsPath,
        to: op.fromAbsPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Remove newly created directories (deepest first) if now empty
  let removedDirsCount = 0;
  const sortedDirs = [...run.createdDirs].sort((a, b) => b.length - a.length);
  for (const dir of sortedDirs) {
    try {
      const entries = await fs.readdir(dir);
      if (entries.length === 0) {
        await fs.rmdir(dir);
        removedDirsCount += 1;
      }
    } catch {
      // ignore non-empty or missing dirs
    }
  }

  const now = new Date().toISOString();
  run.status = 'undone';
  run.undoneAt = now;
  await store.saveRun(run);
  await store.markHistoryUndone(runId);

  const plan = await store.getPlan(run.planId);
  if (plan) {
    plan.status = 'undone';
    plan.updatedAt = now;
    await store.savePlan(plan);
  }

  return {
    runId,
    planId: run.planId,
    restoredCount,
    removedDirsCount,
    errors,
  };
}
