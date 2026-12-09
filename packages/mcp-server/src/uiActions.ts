import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyPlan,
  assertSafeSubdirInDir,
  generateThumbnail,
  hasHiddenPathSegment,
  isPathInside,
  pickFolderNative,
  revealInFinder,
  sanitizeSubdir,
  undoRun,
  updatePlanItem,
  type OrdoStore,
} from '@ordo/core';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function resolveDefaultUiHtmlPath(): string {
  const candidates = [
    process.env.ORDO_UI_HTML,
    path.resolve(__dirname, 'ui.html'),
    path.resolve(__dirname, '../../ui/dist/index.html'),
    path.resolve(__dirname, '../../../packages/ui/dist/index.html'),
    path.resolve(process.cwd(), 'dist/ui.html'),
    path.resolve(process.cwd(), 'packages/ui/dist/index.html'),
  ].filter((p): p is string => Boolean(p));

  return candidates[0];
}

export async function readUiHtml(explicitPath?: string): Promise<string> {
  const candidates = [
    explicitPath,
    process.env.ORDO_UI_HTML,
    path.resolve(__dirname, 'ui.html'),
    path.resolve(__dirname, '../../ui/dist/index.html'),
    path.resolve(__dirname, '../../../packages/ui/dist/index.html'),
    path.resolve(process.cwd(), 'dist/ui.html'),
    path.resolve(process.cwd(), 'packages/ui/dist/index.html'),
  ].filter((p): p is string => Boolean(p));

  for (const target of candidates) {
    try {
      return await fs.readFile(target, 'utf8');
    } catch {
      // try next candidate
    }
  }
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Ordo</title></head>
<body style="font-family:system-ui;padding:24px;">
  <h2>Ordo UI 尚未构建</h2>
  <p>请运行 <code>pnpm run build</code> 生成前端单文件界面 (${resolveDefaultUiHtmlPath()})。</p>
</body>
</html>`;
}

export async function isFileKnownToStore(store: OrdoStore, candidatePath: string): Promise<boolean> {
  let lstat;
  try {
    lstat = await fs.lstat(candidatePath);
  } catch {
    return false;
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) return false;

  let resolved: string;
  try {
    resolved = await fs.realpath(candidatePath);
  } catch {
    return false;
  }

  const settings = await store.getSettings();
  for (const allowed of settings.allowedDirs) {
    try {
      const realAllowed = await fs.realpath(allowed);
      if (isPathInside(realAllowed, resolved)) {
        const rel = path.relative(realAllowed, resolved);
        if (!hasHiddenPathSegment(rel)) return true;
      }
    } catch {
      // ignore missing allowed dir
    }
  }

  const runs = await store.listRuns(30);
  for (const run of runs) {
    for (const op of run.operations) {
      try {
        if ((await fs.realpath(op.toAbsPath)) === resolved) return true;
      } catch {
        // ignore moved/missing
      }
    }
  }
  return false;
}

export async function buildUiStatePayload(store: OrdoStore, planId?: string) {
  const [plans, recentRuns, settings] = await Promise.all([
    store.listPlans(15),
    store.listRuns(15),
    store.getSettings(),
  ]);
  const activePlan = planId ? await store.getPlan(planId) : plans[0] ?? null;
  const recentPlans = plans.map((p) => ({
    planId: p.planId,
    targetDir: p.targetDir,
    summary: p.summary,
    status: p.status,
    updatedAt: p.updatedAt,
    itemCount: p.items.length,
    appliedRunId: p.appliedRunId,
  }));
  return {
    plan: activePlan,
    recentPlans,
    recentRuns,
    settings,
  };
}

const getStateSchema = z.object({ planId: z.string().optional() });
const planIdSchema = z.object({ planId: z.string() });
const pathSchema = z.object({ path: z.string() });
const updateSettingsSchema = z.object({
  privacyMode: z.enum(['standard', 'strict']).optional(),
  requireUiApproval: z.boolean().optional(),
});
const getThumbSchema = z.object({
  filePath: z.string(),
  maxSize: z.number().int().min(64).max(480).optional(),
});
const updateItemSchema = z.object({
  planId: z.string(),
  itemId: z.string(),
  enabled: z.boolean().optional(),
  action: z.enum(['move', 'trash', 'keep']).optional(),
  targetSubdir: z.string().optional(),
  targetName: z.string().optional(),
});
const bulkToggleSchema = z.object({
  planId: z.string(),
  itemIds: z.array(z.string()),
  enabled: z.boolean(),
});
const renameGroupSchema = z.object({
  planId: z.string(),
  itemIds: z.array(z.string()),
  targetSubdir: z.string(),
});
const revealSchema = z.object({ filePath: z.string() });
const undoSchema = z.object({ runId: z.string().optional() });
const searchSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
});

/**
 * Shared UI action dispatcher used by the local standalone browser server (`ordo ui`).
 * Mirrors the exact security checks of the MCP Apps `app_*` tools.
 */
export async function dispatchUiAction(
  store: OrdoStore,
  name: string,
  rawArgs: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  switch (name) {
    case 'app_get_state': {
      const { planId } = getStateSchema.parse(rawArgs);
      return buildUiStatePayload(store, planId);
    }

    case 'app_apply_ordo_plan': {
      const { planId } = planIdSchema.parse(rawArgs);
      const run = await applyPlan(store, planId);
      const state = await buildUiStatePayload(store, planId);
      return { run, ...state };
    }

    case 'undo_ordo_run': {
      const { runId } = undoSchema.parse(rawArgs);
      let targetRunId = runId;
      if (!targetRunId) {
        const runs = await store.listRuns(20);
        const latestApplied = runs.find((r) => r.status === 'applied');
        if (!latestApplied) throw new Error('没有找到可撤回的整理记录');
        targetRunId = latestApplied.runId;
      }
      const undo = await undoRun(store, targetRunId);
      const state = await buildUiStatePayload(store, undo.planId);
      return { undo, ...state };
    }

    case 'search_ordo_history': {
      const { query, limit } = searchSchema.parse(rawArgs);
      const results = await store.searchHistory(query, limit ?? 15);
      return { query, results };
    }

    case 'app_pick_and_allow_dir': {
      const pickedPath = await pickFolderNative();
      if (!pickedPath) {
        const settings = await store.getSettings();
        return { cancelled: true, settings };
      }
      const settings = await store.addAllowedDir(pickedPath);
      return { cancelled: false, pickedPath, settings };
    }

    case 'app_add_allowed_dir': {
      const { path: inputPath } = pathSchema.parse(rawArgs);
      const settings = await store.addAllowedDir(inputPath);
      return { settings };
    }

    case 'app_remove_allowed_dir': {
      const { path: inputPath } = pathSchema.parse(rawArgs);
      const settings = await store.removeAllowedDir(inputPath);
      return { settings };
    }

    case 'app_update_settings': {
      const { privacyMode, requireUiApproval } = updateSettingsSchema.parse(rawArgs);
      const settings = await store.updateSettings({ privacyMode, requireUiApproval });
      return { settings };
    }

    case 'app_clear_caches': {
      return store.clearCachesAndHistory();
    }

    case 'app_get_thumbnail': {
      const { filePath, maxSize } = getThumbSchema.parse(rawArgs);
      const allowed = await isFileKnownToStore(store, filePath);
      if (!allowed) {
        return { error: '文件路径不在授权范围内或为符号链接' };
      }
      const thumb = await generateThumbnail(filePath, maxSize ?? 200);
      if (!thumb) {
        return { unavailable: true };
      }
      return thumb as unknown as Record<string, unknown>;
    }

    case 'app_update_plan_item': {
      const { planId, itemId, enabled, action, targetSubdir, targetName } = updateItemSchema.parse(rawArgs);
      const plan = await updatePlanItem(store, planId, itemId, {
        enabled,
        action,
        targetSubdir,
        targetName,
      });
      return { plan };
    }

    case 'app_bulk_toggle_items': {
      const { planId, itemIds, enabled } = bulkToggleSchema.parse(rawArgs);
      const plan = await store.getPlan(planId);
      if (!plan) throw new Error(`找不到计划: ${planId}`);
      if (plan.status === 'applied') throw new Error('已执行的计划不可编辑');
      const idSet = new Set(itemIds);
      for (const item of plan.items) {
        if (idSet.has(item.itemId) && item.action !== 'keep') {
          item.enabled = enabled;
        }
      }
      plan.updatedAt = new Date().toISOString();
      await store.savePlan(plan);
      return { plan };
    }

    case 'app_rename_group': {
      const { planId, itemIds, targetSubdir } = renameGroupSchema.parse(rawArgs);
      const plan = await store.getPlan(planId);
      if (!plan) throw new Error(`找不到整理计划: ${planId}`);
      if (plan.status === 'applied') {
        throw new Error('该计划已执行，不能直接修改（如需重来可先一键撤回）');
      }
      const cleanSubdir = sanitizeSubdir(targetSubdir);
      if (cleanSubdir) {
        await assertSafeSubdirInDir(plan.targetDir, cleanSubdir);
      }
      const idSet = new Set(itemIds);
      for (const item of plan.items) {
        if (idSet.has(item.itemId) && item.action === 'move') {
          item.targetSubdir = cleanSubdir;
        }
      }
      plan.updatedAt = new Date().toISOString();
      await store.savePlan(plan);
      return { plan, sanitizedSubdir: cleanSubdir };
    }

    case 'app_reveal_in_finder': {
      const { filePath } = revealSchema.parse(rawArgs);
      const allowed = await isFileKnownToStore(store, filePath);
      if (!allowed) {
        return { ok: false, error: '路径未授权或为符号链接' };
      }
      const ok = await revealInFinder(filePath);
      return { ok };
    }

    default:
      throw new Error(`未知操作: ${name}`);
  }
}
