import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

type PlanAction = 'move' | 'trash' | 'keep';

interface PlanItem {
  itemId: string;
  sourceRelPath: string;
  sourceAbsPath: string;
  sizeBytes: number;
  mtimeIso: string;
  kind: string;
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

interface OrdoPlan {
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

interface PlanSummary {
  planId: string;
  targetDir: string;
  summary: string;
  status: 'draft' | 'applied' | 'undone';
  updatedAt: string;
  itemCount: number;
  appliedRunId?: string;
}

interface RunRecord {
  runId: string;
  planId: string;
  targetDir: string;
  appliedAt: string;
  undoneAt?: string;
  status: 'applied' | 'undone';
  operations: Array<{
    itemId: string;
    action: 'move' | 'trash';
    fromAbsPath: string;
    toAbsPath: string;
    originalName: string;
    reason: string;
  }>;
  errors: Array<{ itemId: string; sourceAbsPath: string; error: string }>;
}

interface OrdoSettings {
  allowedDirs: string[];
  privacyMode: 'standard' | 'strict';
  requireUiApproval: boolean;
  updatedAt: string;
}

interface ArchiveIndexEntry {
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

interface BucketGroup {
  key: string;
  label: string;
  kind: 'folder' | 'root' | 'trash' | 'keep' | 'sensitive';
  color: string;
  items: PlanItem[];
  totalBytes: number;
  renamedCount: number;
  enabledCount: number;
  sensitiveCount: number;
  imageRatio: number;
}

const PALETTE = ['#2563EB', '#0EA5E9', '#10B981', '#8B5CF6', '#F59E0B', '#EC4899', '#14B8A6'];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function shortenHome(p: string): string {
  return p
    .replace(/^\/Users\/[^/]+/, '~')
    .replace(/^\/home\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

function kindBadge(kind: string): string {
  switch (kind) {
    case 'image':
      return 'IMG';
    case 'pdf':
      return 'PDF';
    case 'document':
      return 'DOC';
    case 'archive':
      return 'ZIP';
    case 'installer':
      return 'DMG';
    case 'media':
      return 'AV';
    case 'code':
      return 'CODE';
    default:
      return 'FILE';
  }
}

function createLimiter(concurrency: number) {
  let running = 0;
  const queue: Array<() => void> = [];
  return function run<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const exec = () => {
        running += 1;
        fn()
          .then(resolve, reject)
          .finally(() => {
            running -= 1;
            const next = queue.shift();
            if (next) next();
          });
      };
      if (running < concurrency) exec();
      else queue.push(exec);
    });
  };
}

const thumbLimiter = createLimiter(4);

const LazyImg: React.FC<{
  filePath: string;
  kind: string;
  enabled: boolean;
  maxSize?: number;
  fetchThumb: (filePath: string, maxSize: number) => Promise<string | null>;
}> = ({ filePath, kind, enabled, maxSize = 140, fetchThumb }) => {
  const [src, setSrc] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSrc(null);
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          obs.disconnect();
          fetchThumb(filePath, maxSize).then((u) => {
            if (alive && u) setSrc(u);
          });
        }
      },
      { rootMargin: '100px' },
    );
    obs.observe(el);
    return () => {
      alive = false;
      obs.disconnect();
    };
  }, [filePath, enabled, maxSize, fetchThumb]);

  return (
    <div ref={ref} style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {src ? <img src={src} alt="" /> : <span>{kindBadge(kind)}</span>}
    </div>
  );
};

interface LocalBridgeConfig {
  token: string;
  initialPlanId?: string | null;
}

declare global {
  interface Window {
    __ORDO_LOCAL_BRIDGE__?: LocalBridgeConfig;
  }
}

export const App: React.FC = () => {
  const localBridge = typeof window !== 'undefined' ? window.__ORDO_LOCAL_BRIDGE__ : undefined;
  const isStandalone = Boolean(localBridge);
  const appRef = useRef<McpApp | null>(null);
  const thumbCacheRef = useRef<Map<string, string | null>>(new Map());

  const [connected, setConnected] = useState(false);
  const [canMessage, setCanMessage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [tab, setTab] = useState<'plan' | 'runs' | 'search' | 'settings'>('plan');
  const [plan, setPlan] = useState<OrdoPlan | null>(null);
  const [recentPlans, setRecentPlans] = useState<PlanSummary[]>([]);
  const [recentRuns, setRecentRuns] = useState<RunRecord[]>([]);
  const [settings, setSettings] = useState<OrdoSettings | null>(null);
  const [customDirInput, setCustomDirInput] = useState('');
  const [banner, setBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Two-level navigation: null = Bento overview, string = drilled into a bucket key
  const [activeGroupKey, setActiveGroupKey] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<'compact' | 'gallery'>('compact');
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [renamingGroup, setRenamingGroup] = useState(false);
  const [groupDraftName, setGroupDraftName] = useState('');

  // Search & Lightbox
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ArchiveIndexEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [lightbox, setLightbox] = useState<{ label: string; src: string | null; loading: boolean } | null>(null);

  const ingestPayload = useCallback((payload: Record<string, unknown> | undefined) => {
    if (!payload) return;
    if ('plan' in payload) {
      setPlan((payload.plan as OrdoPlan | null) ?? null);
    }
    if (Array.isArray(payload.recentPlans)) {
      setRecentPlans(payload.recentPlans as PlanSummary[]);
    }
    if (Array.isArray(payload.recentRuns)) {
      setRecentRuns(payload.recentRuns as RunRecord[]);
    }
    if (payload.settings && typeof payload.settings === 'object') {
      setSettings(payload.settings as OrdoSettings);
    }
    setLoading(false);
  }, []);

  const callTool = useCallback(async (name: string, args: Record<string, unknown> = {}) => {
    const bridge = typeof window !== 'undefined' ? window.__ORDO_LOCAL_BRIDGE__ : undefined;
    if (bridge) {
      const resp = await fetch('/api/tool', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Ordo-Token': bridge.token,
        },
        body: JSON.stringify({ name, args }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        structuredContent?: Record<string, unknown>;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `请求失败 (${resp.status})`);
      }
      return data.structuredContent ?? {};
    }

    const app = appRef.current;
    if (!app) throw new Error('未连接到宿主应用');
    const res = await app.callServerTool({ name, arguments: args });
    // A partial undo still supplies updated history and the remaining operations.
    if (res.isError && !(name === 'undo_ordo_run' && res.structuredContent?.undo)) {
      const msg =
        res.content?.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ??
        '操作失败';
      throw new Error(msg);
    }
    return (res.structuredContent as Record<string, unknown> | undefined) ?? {};
  }, []);

  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.__ORDO_LOCAL_BRIDGE__ : undefined;
    if (bridge) {
      document.body.classList.add('standalone-browser');
      let alive = true;
      setConnected(true);
      setCanMessage(false);
      callTool('app_get_state', bridge.initialPlanId ? { planId: bridge.initialPlanId } : {})
        .then((state) => {
          if (alive) ingestPayload(state);
        })
        .catch((err) => {
          if (alive) {
            setBanner({ tone: 'error', text: err instanceof Error ? err.message : '加载工作台状态失败' });
            setLoading(false);
          }
        });
      return () => {
        alive = false;
        document.body.classList.remove('standalone-browser');
      };
    }

    const app = new McpApp({ name: 'Ordo', version: '0.3.2' }, {});
    appRef.current = app;

    app.ontoolinput = () => setLoading(true);
    app.ontoolresult = (result) => {
      setActiveGroupKey(null);
      setExpandedItemId(null);
      ingestPayload(result.structuredContent as Record<string, unknown> | undefined);
    };
    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    let alive = true;
    app
      .connect()
      .then(async () => {
        if (!alive) return;
        setConnected(true);
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        const caps = app.getHostCapabilities();
        setCanMessage(Boolean((caps as Record<string, unknown> | undefined)?.message));
        try {
          const state = await callTool('app_get_state');
          if (alive) ingestPayload(state);
        } catch {
          if (alive) setLoading(false);
        }
      })
      .catch(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [callTool, ingestPayload]);

  const fetchThumb = useCallback(
    async (filePath: string, maxSize = 140): Promise<string | null> => {
      const key = `${filePath}::${maxSize}`;
      if (thumbCacheRef.current.has(key)) return thumbCacheRef.current.get(key) ?? null;
      return thumbLimiter(async () => {
        try {
          const data = await callTool('app_get_thumbnail', { filePath, maxSize });
          const url = typeof data.dataUrl === 'string' ? data.dataUrl : null;
          thumbCacheRef.current.set(key, url);
          return url;
        } catch {
          thumbCacheRef.current.set(key, null);
          return null;
        }
      });
    },
    [callTool],
  );

  const handlePreview = useCallback(
    async (filePath: string, label: string) => {
      setLightbox({ label, src: null, loading: true });
      const url = await fetchThumb(filePath, 480);
      setLightbox({ label, src: url, loading: false });
    },
    [fetchThumb],
  );

  const handleUpdateItem = useCallback(
    async (
      itemId: string,
      patch: { enabled?: boolean; action?: PlanAction; targetSubdir?: string; targetName?: string },
    ) => {
      if (!plan) return;
      setPlan((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) => {
                if (it.itemId !== itemId) return it;
                const next = { ...it, ...patch };
                if (patch.action === 'keep') next.enabled = false;
                else if (patch.action && patch.enabled === undefined) next.enabled = true;
                return next;
              }),
            }
          : prev,
      );
      try {
        const res = await callTool('app_update_plan_item', { planId: plan.planId, itemId, ...patch });
        if (res.plan) setPlan(res.plan as OrdoPlan);
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '保存修改失败' });
      }
    },
    [plan, callTool],
  );

  const handleBulkToggle = useCallback(
    async (itemIds: string[], enabled: boolean) => {
      if (!plan || itemIds.length === 0) return;
      try {
        const res = await callTool('app_bulk_toggle_items', { planId: plan.planId, itemIds, enabled });
        if (res.plan) setPlan(res.plan as OrdoPlan);
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '批量更新失败' });
      }
    },
    [plan, callTool],
  );

  const handleRenameGroup = useCallback(
    async (group: BucketGroup, nextDir: string) => {
      if (!plan || !nextDir.trim()) {
        setRenamingGroup(false);
        return;
      }
      try {
        const res = await callTool('app_rename_group', {
          planId: plan.planId,
          itemIds: group.items.map((i) => i.itemId),
          targetSubdir: nextDir.trim(),
        });
        if (res.plan) {
          setPlan(res.plan as OrdoPlan);
          const sanitized = typeof res.sanitizedSubdir === 'string' ? res.sanitizedSubdir : nextDir.trim();
          setActiveGroupKey(sanitized ? `dir::${sanitized}` : '__root__');
        }
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '重命名目录失败' });
      } finally {
        setRenamingGroup(false);
      }
    },
    [plan, callTool],
  );

  const handleApply = useCallback(async () => {
    if (!plan) return;
    setBusy(true);
    setBanner(null);
    try {
      // Call the app-only human-approved execution endpoint
      const res = await callTool('app_apply_ordo_plan', { planId: plan.planId });
      ingestPayload(res);
      const run = res.run as RunRecord | undefined;
      const errCount = run?.errors?.length ?? 0;
      setBanner({
        tone: errCount > 0 ? 'error' : 'success',
        text: `整理完成：成功处理 ${run?.operations?.length ?? 0} 个文件${errCount > 0 ? `，${errCount} 个失败` : ''}。随时支持一键撤回。`,
      });
    } catch (err) {
      setBanner({ tone: 'error', text: err instanceof Error ? err.message : '执行失败' });
    } finally {
      setBusy(false);
    }
  }, [plan, callTool, ingestPayload]);

  const handleUndo = useCallback(
    async (runId: string) => {
      setBusy(true);
      setBanner(null);
      try {
        const res = await callTool('undo_ordo_run', { runId });
        ingestPayload(res);
        const undo = res.undo as { restoredCount: number; removedDirsCount: number; errors: { error: string }[] };
        if (!Array.isArray(undo?.errors)) throw new Error('未收到完整的撤回结果，请检查整理记录');
        const failed = undo.errors.length;
        setBanner({
          tone: failed ? 'error' : 'success',
          text: failed
            ? `已还原 ${undo.restoredCount} 项，${failed} 项未撤回。${undo.errors[0].error}。`
            : `已一键撤回：原路还原 ${undo.restoredCount} 个文件，清理新建空目录 ${undo.removedDirsCount} 个。`,
        });
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '撤回失败' });
      } finally {
        setBusy(false);
      }
    },
    [callTool, ingestPayload],
  );

  const handleSwitchPlan = useCallback(
    async (planId: string) => {
      setLoading(true);
      setActiveGroupKey(null);
      setBanner(null);
      try {
        const res = await callTool('app_get_state', { planId });
        ingestPayload(res);
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '加载方案失败' });
        setLoading(false);
      }
    },
    [callTool, ingestPayload],
  );

  const handleReveal = useCallback(
    async (filePath: string) => {
      try {
        await callTool('app_reveal_in_finder', { filePath });
      } catch {
        // ignore
      }
    },
    [callTool],
  );

  const handleSearch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setSearching(true);
      try {
        const res = await callTool('search_ordo_history', { query: searchQuery, limit: 30 });
        setSearchResults((res.results as ArchiveIndexEntry[]) ?? []);
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '搜索失败' });
      } finally {
        setSearching(false);
      }
    },
    [searchQuery, callTool],
  );

  const triggerQuickScan = useCallback(
    async (folder: string, nextOffset?: number | null) => {
      const msg =
        typeof nextOffset === 'number' && nextOffset > 0
          ? `请用 Ordo 继续扫描 ${folder} 的下一批文件（offset=${nextOffset}）并给出原地整理方案。`
          : `请用 Ordo 扫描 ${folder} 并给出原地整理和重命名方案。`;
      if (isStandalone) {
        try {
          await navigator.clipboard?.writeText(msg);
          setBanner({
            tone: 'success',
            text: `已复制扫描指令，直接粘贴到 Codex / Cursor / Claude Code / Pi 对话框即可：「${msg}」`,
          });
        } catch {
          setBanner({
            tone: 'success',
            text: `请在 Agent 对话框发送：「${msg}」`,
          });
        }
        return;
      }
      const app = appRef.current;
      if (!app || !canMessage) return;
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: msg }],
      });
    },
    [canMessage, isStandalone],
  );

  const handlePickFolder = useCallback(async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool('app_pick_and_allow_dir');
      ingestPayload(res);
      if (!res.cancelled && typeof res.pickedPath === 'string') {
        setBanner({
          tone: 'success',
          text: `已授权目录：${shortenHome(res.pickedPath)}。现在可以直接点击「扫描整理」或在对话中指定该目录。`,
        });
      }
    } catch (err) {
      setBanner({ tone: 'error', text: err instanceof Error ? err.message : '选择或授权目录失败' });
    } finally {
      setBusy(false);
    }
  }, [callTool, ingestPayload]);

  const handleAddManualDir = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!customDirInput.trim()) return;
      setBusy(true);
      setBanner(null);
      try {
        const res = await callTool('app_add_allowed_dir', { path: customDirInput.trim() });
        ingestPayload(res);
        setBanner({ tone: 'success', text: `已授权目录：${customDirInput.trim()}` });
        setCustomDirInput('');
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '目录授权失败' });
      } finally {
        setBusy(false);
      }
    },
    [customDirInput, callTool, ingestPayload],
  );

  const handleRemoveDir = useCallback(
    async (dirPath: string) => {
      setBusy(true);
      setBanner(null);
      try {
        const res = await callTool('app_remove_allowed_dir', { path: dirPath });
        ingestPayload(res);
        setBanner({ tone: 'success', text: `已撤销目录授权：${shortenHome(dirPath)}` });
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '撤销授权失败' });
      } finally {
        setBusy(false);
      }
    },
    [callTool, ingestPayload],
  );

  const handleUpdateSettings = useCallback(
    async (patch: { privacyMode?: 'standard' | 'strict'; requireUiApproval?: boolean }) => {
      setBusy(true);
      setBanner(null);
      try {
        const res = await callTool('app_update_settings', patch);
        ingestPayload(res);
        setBanner({ tone: 'success', text: '安全与隐私配置已保存到本地。' });
      } catch (err) {
        setBanner({ tone: 'error', text: err instanceof Error ? err.message : '保存配置失败' });
      } finally {
        setBusy(false);
      }
    },
    [callTool, ingestPayload],
  );

  const handleClearCaches = useCallback(async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await callTool('app_clear_caches');
      setSearchResults([]);
      setBanner({
        tone: 'success',
        text: `已清空本地扫描缓存（${String(res.clearedScans ?? 0)} 份）与历史检索索引。`,
      });
    } catch (err) {
      setBanner({ tone: 'error', text: err instanceof Error ? err.message : '清理缓存失败' });
    } finally {
      setBusy(false);
    }
  }, [callTool]);

  // Build Bento buckets
  const buckets = useMemo<BucketGroup[]>(() => {
    if (!plan) return [];
    const map = new Map<string, { key: string; label: string; kind: BucketGroup['kind']; items: PlanItem[] }>();

    for (const it of plan.items) {
      let key: string;
      let label: string;
      let kind: BucketGroup['kind'];
      if (it.action === 'trash') {
        key = '__trash__';
        label = '移入废纸篓';
        kind = 'trash';
      } else if (it.action === 'keep') {
        key = '__keep__';
        label = '保留不动';
        kind = 'keep';
      } else if (it.targetSubdir) {
        key = `dir::${it.targetSubdir}`;
        label = it.targetSubdir;
        kind = 'folder';
      } else {
        key = '__root__';
        label = '原地重命名';
        kind = 'root';
      }
      const g = map.get(key) ?? { key, label, kind, items: [] };
      g.items.push(it);
      map.set(key, g);
    }

    const weight = (k: BucketGroup['kind']) => (k === 'folder' ? 0 : k === 'root' ? 1 : k === 'trash' ? 2 : 3);
    const list = Array.from(map.values()).sort((a, b) => weight(a.kind) - weight(b.kind) || b.items.length - a.items.length);

    let colorIdx = 0;
    return list.map((g) => {
      const color =
        g.kind === 'trash'
          ? '#DC2626'
          : g.kind === 'keep'
            ? '#D97706'
            : PALETTE[colorIdx++ % PALETTE.length];
      let totalBytes = 0;
      let renamedCount = 0;
      let enabledCount = 0;
      let sensitiveCount = 0;
      let visualCount = 0;
      for (const it of g.items) {
        totalBytes += it.sizeBytes;
        if (it.action === 'move' && it.targetName !== it.sourceRelPath) renamedCount += 1;
        if (it.enabled && it.action !== 'keep') enabledCount += 1;
        if (it.sensitive) sensitiveCount += 1;
        if (it.supportsThumbnail) visualCount += 1;
      }
      return {
        ...g,
        color,
        totalBytes,
        renamedCount,
        enabledCount,
        sensitiveCount,
        imageRatio: g.items.length > 0 ? visualCount / g.items.length : 0,
      };
    });
  }, [plan]);

  const sensitiveBucket = useMemo<BucketGroup | null>(() => {
    if (!plan) return null;
    const sensItems = plan.items.filter((it) => it.sensitive);
    if (sensItems.length === 0) return null;
    let totalBytes = 0;
    let enabledCount = 0;
    let visualCount = 0;
    for (const it of sensItems) {
      totalBytes += it.sizeBytes;
      if (it.enabled && it.action !== 'keep') enabledCount += 1;
      if (it.supportsThumbnail) visualCount += 1;
    }
    return {
      key: '__sensitive__',
      label: '🛡️ 敏感与隐私文件（已本地拦截/脱敏）',
      kind: 'sensitive',
      color: '#DC2626',
      items: sensItems,
      totalBytes,
      renamedCount: 0,
      enabledCount,
      sensitiveCount: sensItems.length,
      imageRatio: sensItems.length > 0 ? visualCount / sensItems.length : 0,
    };
  }, [plan]);

  const overviewStats = useMemo(() => {
    const folderCount = buckets.filter((b) => b.kind === 'folder').length;
    const trashBucket = buckets.find((b) => b.kind === 'trash');
    const keepBucket = buckets.find((b) => b.kind === 'keep');
    const enabledTotal = buckets.reduce((acc, b) => acc + b.enabledCount, 0);
    const renamedTotal = buckets.reduce((acc, b) => acc + b.renamedCount, 0);
    const sensitiveTotal = sensitiveBucket?.items.length ?? 0;
    const sensitiveHighTotal = sensitiveBucket?.items.filter((i) => i.sensitiveLevel === 'high').length ?? 0;
    return {
      total: plan?.items.length ?? 0,
      folderCount,
      trashCount: trashBucket?.items.length ?? 0,
      trashBytes: trashBucket?.totalBytes ?? 0,
      keepCount: keepBucket?.items.length ?? 0,
      sensitiveTotal,
      sensitiveHighTotal,
      enabledTotal,
      renamedTotal,
    };
  }, [buckets, plan, sensitiveBucket]);

  const activeGroup = useMemo(() => {
    if (!activeGroupKey) return null;
    if (activeGroupKey === '__sensitive__') return sensitiveBucket;
    return buckets.find((b) => b.key === activeGroupKey) ?? null;
  }, [buckets, activeGroupKey, sensitiveBucket]);

  const openBucket = useCallback((bucket: BucketGroup) => {
    setActiveGroupKey(bucket.key);
    setExpandedItemId(null);
    setRenamingGroup(false);
    // Auto-select gallery wall for screenshot/image-heavy folders!
    setDetailMode(bucket.imageRatio >= 0.65 ? 'gallery' : 'compact');
  }, []);

  const isApplied = plan?.status === 'applied';

  return (
    <div className="app-shell">
      <header className="header">
        <div className="brand-row">
          <div className="brand-icon">O</div>
          <span className="brand-title">Ordo</span>
          {plan && (
            <span className="path-badge" title={plan.targetDir}>
              {shortenHome(plan.targetDir)}
            </span>
          )}
          {plan && (
            <span className={`status-pill status-${plan.status}`}>
              {plan.status === 'draft' ? '待确认' : plan.status === 'applied' ? '已执行' : '已撤回'}
            </span>
          )}
        </div>

        <nav className="tabs">
          <button className={`tab-btn ${tab === 'plan' ? 'active' : ''}`} onClick={() => setTab('plan')}>
            整理总览
          </button>
          <button className={`tab-btn ${tab === 'runs' ? 'active' : ''}`} onClick={() => setTab('runs')}>
            历史撤回 ({recentRuns.length})
          </button>
          <button
            className={`tab-btn ${tab === 'search' ? 'active' : ''}`}
            onClick={() => {
              setTab('search');
              if (searchResults.length === 0) {
                callTool('search_ordo_history', { query: '', limit: 20 })
                  .then((res) => setSearchResults((res.results as ArchiveIndexEntry[]) ?? []))
                  .catch(() => {});
              }
            }}
          >
            找回文件
          </button>
          <button className={`tab-btn ${tab === 'settings' ? 'active' : ''}`} onClick={() => setTab('settings')}>
            目录与安全
          </button>
        </nav>
      </header>

      <main className="main">
        {banner && (
          <div className={`banner ${banner.tone}`}>
            <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{banner.text}</span>
            <button className="ghost-btn" onClick={() => setBanner(null)}>
              关闭
            </button>
          </div>
        )}

        {tab === 'plan' && (
          <>
            {loading && !plan ? (
              <div className="empty-state">正在加载整理方案...</div>
            ) : !plan ? (
              <div className="empty-state">
                <div style={{ fontWeight: 650, fontSize: 15 }}>还没有待确认的整理方案</div>
                <div style={{ color: 'var(--text-2)', maxWidth: 400 }}>
                  让 Agent 扫描你的本地目录，即可在这里一屏鸟瞰所有归类去向与缩略图。
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
                  {(canMessage || isStandalone) &&
                    (settings?.allowedDirs ?? ['~/Downloads', '~/Desktop']).map((dir) => (
                      <button key={dir} className="primary-btn" onClick={() => triggerQuickScan(shortenHome(dir))}>
                        {isStandalone ? `复制指令 · ${shortenHome(dir)}` : `扫描 ${shortenHome(dir)}`}
                      </button>
                    ))}
                  <button className="ghost-btn" onClick={() => setTab('settings')}>
                    📂 指定其他目录与安全设置
                  </button>
                </div>
              </div>
            ) : !activeGroup ? (
              /* ===== LEVEL 1: ONE-SCREEN BENTO OVERVIEW ===== */
              <>
                <section className="hero-card">
                  <div className="hero-top">
                    <div className="hero-flow">
                      <span className="hero-metric">{overviewStats.total} 个散落文件</span>
                      <span className="hero-arrow">→</span>
                      <span className="hero-metric">{overviewStats.folderCount} 个清晰目录</span>
                      {overviewStats.renamedTotal > 0 && (
                        <span className="hero-sub">· 自动规范命名 {overviewStats.renamedTotal} 项</span>
                      )}
                      {overviewStats.trashCount > 0 && (
                        <span className="hero-sub">· 可释放 {formatBytes(overviewStats.trashBytes)}</span>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      {plan.batchMeta?.hasMore && (canMessage || isStandalone) && (
                        <button
                          className="ghost-btn"
                          onClick={() =>
                            triggerQuickScan(
                              shortenHome(plan.targetDir),
                              isApplied ? 0 : plan.batchMeta?.nextOffset,
                            )
                          }
                        >
                          {isStandalone
                            ? `复制下一批指令（余 ${plan.batchMeta.remainingFiles} 项）`
                            : `还有 ${plan.batchMeta.remainingFiles} 项 · 扫下一批 →`}
                        </button>
                      )}
                      {recentPlans.length > 1 && (
                        <select
                          className="plan-select"
                          value={plan.planId}
                          onChange={(e) => handleSwitchPlan(e.target.value)}
                        >
                          {recentPlans.map((p) => (
                            <option key={p.planId} value={p.planId}>
                              {shortenHome(p.targetDir)} ({p.itemCount}项)
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Proportional category bar */}
                  <div className="seg-bar" title="各分类文件数量占比">
                    {buckets.map((b) => (
                      <div
                        key={b.key}
                        className="seg-part"
                        style={{
                          width: `${(b.items.length / Math.max(1, overviewStats.total)) * 100}%`,
                          background: b.color,
                          opacity: b.kind === 'keep' || b.enabledCount === 0 ? 0.3 : 0.9,
                        }}
                      />
                    ))}
                  </div>

                  {/* High-attention quick jump chips */}
                  {(overviewStats.sensitiveTotal > 0 ||
                    overviewStats.trashCount > 0 ||
                    overviewStats.keepCount > 0) && (
                    <div className="attention-row">
                      {overviewStats.sensitiveTotal > 0 && sensitiveBucket && (
                        <button
                          className="attention-chip sensitive"
                          onClick={() => openBucket(sensitiveBucket)}
                        >
                          <span>
                            🛡️ 隐私守卫：命中 {overviewStats.sensitiveTotal} 项敏感文件
                            {overviewStats.sensitiveHighTotal > 0
                              ? `（${overviewStats.sensitiveHighTotal} 项高危正文已本地拦截）`
                              : '（已本地脱敏）'}
                          </span>
                          <span>→</span>
                        </button>
                      )}
                      {overviewStats.trashCount > 0 && (
                        <button
                          className="attention-chip trash"
                          onClick={() => {
                            const b = buckets.find((x) => x.kind === 'trash');
                            if (b) openBucket(b);
                          }}
                        >
                          <span>🗑️ 核对待清理 {overviewStats.trashCount} 项（{formatBytes(overviewStats.trashBytes)}）</span>
                          <span>→</span>
                        </button>
                      )}
                      {overviewStats.keepCount > 0 && (
                        <button
                          className="attention-chip keep"
                          onClick={() => {
                            const b = buckets.find((x) => x.kind === 'keep');
                            if (b) openBucket(b);
                          }}
                        >
                          <span>⏸️ 默认保留 {overviewStats.keepCount} 项</span>
                          <span>→</span>
                        </button>
                      )}
                    </div>
                  )}
                </section>

                {/* Bento Folder Grid */}
                <section className="bento-grid">
                  {buckets.map((bucket) => {
                    const actionable = bucket.kind !== 'keep';
                    const isChecked = actionable && bucket.enabledCount > 0;
                    const previews = bucket.items.slice(0, 4);

                    return (
                      <div
                        key={bucket.key}
                        className={`folder-card ${
                          actionable && !isChecked ? 'muted' : ''
                        } ${bucket.kind === 'trash' ? 'trash-card' : ''} ${
                          bucket.kind === 'keep' ? 'keep-card' : ''
                        }`}
                        onClick={() => openBucket(bucket)}
                      >
                        <div className="folder-card-top">
                          <div className="folder-name-wrap">
                            <span className="folder-dot" style={{ background: bucket.color }} />
                            <span className="folder-name" title={bucket.label}>
                              {bucket.label}
                            </span>
                            <span className="folder-count">{bucket.items.length}</span>
                          </div>

                          {actionable && !isApplied && (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              title={isChecked ? '取消勾选整组' : '勾选整组'}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                handleBulkToggle(
                                  bucket.items.map((i) => i.itemId),
                                  e.target.checked,
                                )
                              }
                            />
                          )}
                        </div>

                        <div className="collage-strip">
                          {previews.map((it) => (
                            <div key={it.itemId} className="collage-slot" title={it.targetName}>
                              {it.sensitiveLevel === 'high' ? (
                                <div className="privacy-shield">🔒</div>
                              ) : (
                                <LazyImg
                                  filePath={it.sourceAbsPath}
                                  kind={it.kind}
                                  enabled={it.supportsThumbnail && !isApplied}
                                  maxSize={100}
                                  fetchThumb={fetchThumb}
                                />
                              )}
                            </div>
                          ))}
                          {Array.from({ length: Math.max(0, 4 - previews.length) }).map((_, i) => (
                            <div key={`empty-${i}`} className="collage-slot" style={{ opacity: 0.25 }} />
                          ))}
                        </div>

                        <div className="folder-card-foot">
                          <span>
                            {formatBytes(bucket.totalBytes)}
                            {bucket.renamedCount > 0 ? ` · 改名 ${bucket.renamedCount}` : ''}
                            {bucket.sensitiveCount > 0 ? ` · 🛡️${bucket.sensitiveCount}` : ''}
                          </span>
                          <span className="drill-hint">查看明细 →</span>
                        </div>
                      </div>
                    );
                  })}
                </section>
              </>
            ) : (
              /* ===== LEVEL 2: DRILL-DOWN SINGLE BUCKET VIEW ===== */
              <>
                <div className="drill-bar">
                  <div className="drill-left">
                    <button className="back-btn" onClick={() => setActiveGroupKey(null)}>
                      ← 返回总览
                    </button>
                    <span className="folder-dot" style={{ background: activeGroup.color }} />

                    {renamingGroup && activeGroup.kind === 'folder' && !isApplied ? (
                      <form
                        style={{ display: 'flex', gap: 5, alignItems: 'center' }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleRenameGroup(activeGroup, groupDraftName);
                        }}
                      >
                        <input
                          className="inline-input subdir"
                          autoFocus
                          value={groupDraftName}
                          onChange={(e) => setGroupDraftName(e.target.value)}
                        />
                        <button className="primary-btn" style={{ padding: '4px 9px' }} type="submit">
                          保存
                        </button>
                        <button className="ghost-btn" type="button" onClick={() => setRenamingGroup(false)}>
                          取消
                        </button>
                      </form>
                    ) : (
                      <>
                        <strong style={{ fontSize: 13.5 }}>{activeGroup.label}</strong>
                        <span className="folder-count">{activeGroup.items.length} 项</span>
                        {activeGroup.kind === 'folder' && !isApplied && (
                          <button
                            className="ghost-btn"
                            onClick={() => {
                              setGroupDraftName(activeGroup.label);
                              setRenamingGroup(true);
                            }}
                          >
                            改目录名
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  <div className="drill-right">
                    <div className="view-switch">
                      <button
                        className={`view-btn ${detailMode === 'compact' ? 'active' : ''}`}
                        onClick={() => setDetailMode('compact')}
                      >
                        紧凑列表
                      </button>
                      <button
                        className={`view-btn ${detailMode === 'gallery' ? 'active' : ''}`}
                        onClick={() => setDetailMode('gallery')}
                      >
                        缩略图墙
                      </button>
                    </div>

                    {activeGroup.kind !== 'keep' && !isApplied && (() => {
                      const actionableIds = activeGroup.items.filter((i) => i.action !== 'keep').map((i) => i.itemId);
                      if (actionableIds.length === 0) return null;
                      const shouldSelectAll = activeGroup.enabledCount < actionableIds.length;
                      return (
                        <button
                          className="ghost-btn"
                          onClick={() => handleBulkToggle(actionableIds, shouldSelectAll)}
                        >
                          {shouldSelectAll ? '全选本组' : '取消本组'}
                        </button>
                      );
                    })()}
                  </div>
                </div>

                {detailMode === 'gallery' ? (
                  <div className="gallery-grid">
                    {activeGroup.items.map((item) => (
                      <div
                        key={item.itemId}
                        className={`gallery-card ${!item.enabled || item.action === 'keep' ? 'disabled' : ''}`}
                      >
                        {item.action !== 'keep' && (
                          <input
                            type="checkbox"
                            className="gallery-check"
                            checked={item.enabled}
                            disabled={isApplied}
                            onChange={(e) => handleUpdateItem(item.itemId, { enabled: e.target.checked })}
                          />
                        )}
                        <div
                          className="gallery-media"
                          onClick={() => {
                            if (item.supportsThumbnail && !isApplied) {
                              handlePreview(item.sourceAbsPath, item.targetName);
                            }
                          }}
                        >
                          {item.sensitiveLevel === 'high' ? (
                            <div className="privacy-shield">🔒 隐私文件（点此预览）</div>
                          ) : (
                            <LazyImg
                              filePath={item.sourceAbsPath}
                              kind={item.kind}
                              enabled={item.supportsThumbnail && !isApplied}
                              maxSize={220}
                              fetchThumb={fetchThumb}
                            />
                          )}
                        </div>
                        <div className="gallery-caption">
                          <div className="gallery-title" title={item.targetName}>
                            {item.targetName}
                          </div>
                          <div className="gallery-sub" title={item.sourceRelPath}>
                            {item.targetName !== item.sourceRelPath ? `原: ${item.sourceRelPath}` : formatBytes(item.sizeBytes)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="compact-list">
                    {activeGroup.items.map((item) => {
                      const isExpanded = expandedItemId === item.itemId;
                      const renamed = item.action === 'move' && item.targetName !== item.sourceRelPath;

                      return (
                        <div key={item.itemId} className="compact-row-wrap">
                          <div className={`compact-row ${!item.enabled || item.action === 'keep' ? 'disabled' : ''}`}>
                            <input
                              type="checkbox"
                              checked={item.enabled && item.action !== 'keep'}
                              disabled={isApplied || item.action === 'keep'}
                              onChange={(e) => handleUpdateItem(item.itemId, { enabled: e.target.checked })}
                            />

                            <div
                              className="mini-thumb"
                              title={item.supportsThumbnail ? '点击查看大图' : item.sourceRelPath}
                              onClick={() => {
                                if (item.supportsThumbnail && !isApplied) {
                                  handlePreview(item.sourceAbsPath, item.targetName);
                                }
                              }}
                            >
                              {item.sensitiveLevel === 'high' ? (
                                <div className="privacy-shield">🔒</div>
                              ) : (
                                <LazyImg
                                  filePath={item.sourceAbsPath}
                                  kind={item.kind}
                                  enabled={item.supportsThumbnail && !isApplied}
                                  maxSize={100}
                                  fetchThumb={fetchThumb}
                                />
                              )}
                            </div>

                            <div className="row-names">
                              <div className="row-primary" title={item.targetName}>
                                {item.action === 'move' ? item.targetName : item.sourceRelPath}
                              </div>
                              <div className="row-secondary" title={item.reason}>
                                {renamed ? `原: ${item.sourceRelPath} · ` : ''}
                                {formatBytes(item.sizeBytes)} · {item.reason}
                              </div>
                            </div>

                            <div className="row-actions">
                              {item.sensitiveLevel === 'high' && (
                                <span className="tag-mini sens-high">🛡️ 凭据已拦截</span>
                              )}
                              {item.sensitiveLevel === 'medium' && (
                                <span className="tag-mini sens-med">🛡️ 隐私脱敏</span>
                              )}
                              {item.hints.includes('duplicate') && <span className="tag-mini warn">重复</span>}
                              {item.hints.includes('old-installer') && <span className="tag-mini warn">旧安装包</span>}
                              {item.hints.includes('ocr-extracted') && <span className="tag-mini info">OCR</span>}
                              <button
                                className="icon-btn"
                                onClick={() => setExpandedItemId(isExpanded ? null : item.itemId)}
                              >
                                {isExpanded ? '收起' : '编辑'}
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="row-drawer">
                              <div className="dest-editor">
                                <select
                                  className="action-select"
                                  value={item.action}
                                  disabled={isApplied}
                                  onChange={(e) =>
                                    handleUpdateItem(item.itemId, { action: e.target.value as PlanAction })
                                  }
                                >
                                  <option value="move">归类/重命名</option>
                                  <option value="trash">移入废纸篓</option>
                                  <option value="keep">保持不动</option>
                                </select>

                                {item.action === 'move' && (
                                  <>
                                    <input
                                      className="inline-input subdir"
                                      placeholder="子目录"
                                      defaultValue={item.targetSubdir}
                                      key={`${item.itemId}-dir-${item.targetSubdir}`}
                                      disabled={isApplied}
                                      onBlur={(e) => {
                                        if (e.target.value !== item.targetSubdir) {
                                          handleUpdateItem(item.itemId, { targetSubdir: e.target.value });
                                        }
                                      }}
                                    />
                                    <input
                                      className="inline-input filename"
                                      placeholder="新文件名"
                                      defaultValue={item.targetName}
                                      key={`${item.itemId}-name-${item.targetName}`}
                                      disabled={isApplied}
                                      onBlur={(e) => {
                                        if (e.target.value !== item.targetName) {
                                          handleUpdateItem(item.itemId, { targetName: e.target.value });
                                        }
                                      }}
                                    />
                                  </>
                                )}

                                {!isApplied && (
                                  <button className="ghost-btn" onClick={() => handleReveal(item.sourceAbsPath)}>
                                    打开位置
                                  </button>
                                )}
                              </div>

                              {item.sensitive && item.sensitiveReasons && item.sensitiveReasons.length > 0 && (
                                <div className="sens-reason-box">
                                  🛡️ 本地隐私守卫：{item.sensitiveReasons.join('；')}
                                </div>
                              )}
                              {item.snippet && <div className="snippet-box">内容摘要：{item.snippet}</div>}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tab === 'runs' && (
          <>
            {recentRuns.length === 0 ? (
              <div className="empty-state">暂无整理执行记录</div>
            ) : (
              recentRuns.map((run) => (
                <div key={run.runId} className="run-card">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong>{shortenHome(run.targetDir)}</strong>
                      <span className={`status-pill status-${run.status}`}>
                        {run.status === 'applied' ? '已生效' : '已撤回'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                      处理 {run.operations.length} 个文件 · {new Date(run.appliedAt).toLocaleString('zh-CN')}
                    </div>
                  </div>
                  {run.status === 'applied' && (
                    <button className="danger-btn" disabled={busy} onClick={() => handleUndo(run.runId)}>
                      {busy ? '撤回中...' : '一键撤回'}
                    </button>
                  )}
                </div>
              ))
            )}
          </>
        )}

        {tab === 'search' && (
          <>
            <form className="search-bar" onSubmit={handleSearch}>
              <input
                className="search-input"
                placeholder="输入原文件名、新名字或截图 OCR 关键词..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <button className="primary-btn" type="submit" disabled={searching}>
                {searching ? '搜索中...' : '找回'}
              </button>
            </form>
            {searchResults.length === 0 ? (
              <div className="empty-state">没有匹配的归档记录</div>
            ) : (
              searchResults.map((entry, idx) => (
                <div key={`${entry.runId}-${idx}`} className="run-card">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>
                      {entry.originalName} → {shortenHome(entry.toAbsPath)}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{entry.reason}</div>
                  </div>
                  <button className="ghost-btn" onClick={() => handleReveal(entry.toAbsPath)}>
                    打开位置
                  </button>
                </div>
              ))
            )}
          </>
        )}

        {tab === 'settings' && (
          <>
            <section className="settings-section">
              <div className="settings-title">
                <span>📂 已授权目录白名单</span>
                <button className="primary-btn" disabled={busy} onClick={handlePickFolder}>
                  {busy ? '等待选择...' : '+ 选择文件夹并授权'}
                </button>
              </div>
              <div className="settings-desc">
                为防止越权访问，Ordo 仅允许扫描与整理白名单内的文件夹（系统目录、隐藏目录、~/.ssh 等均被代码层硬封禁）。无界面 Agent 用户也可在终端运行 <code>ordo allow &lt;目录&gt;</code> 授权。
              </div>

              <div className="dir-list">
                {(settings?.allowedDirs ?? []).map((dir) => (
                  <div key={dir} className="dir-row">
                    <span className="dir-path" title={dir}>
                      {shortenHome(dir)}
                    </span>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      {(canMessage || isStandalone) && (
                        <button className="ghost-btn" onClick={() => triggerQuickScan(shortenHome(dir))}>
                          {isStandalone ? '复制扫描指令' : '扫描整理'}
                        </button>
                      )}
                      <button
                        className="ghost-btn"
                        disabled={busy || (settings?.allowedDirs.length ?? 0) <= 1}
                        onClick={() => handleRemoveDir(dir)}
                      >
                        移除
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <form className="search-bar" onSubmit={handleAddManualDir}>
                <input
                  className="search-input"
                  placeholder="或手动输入目录路径，如 ~/Documents/临时素材"
                  value={customDirInput}
                  onChange={(e) => setCustomDirInput(e.target.value)}
                />
                <button className="ghost-btn" type="submit" disabled={busy || !customDirInput.trim()}>
                  添加授权
                </button>
              </form>
            </section>

            <section className="settings-section">
              <div className="settings-title">
                <span>🛡️ 隐私模式</span>
                <span className="status-pill status-draft">
                  当前：{settings?.privacyMode === 'strict' ? '严格零正文' : '标准脱敏'}
                </span>
              </div>
              <div className="mode-grid">
                <button
                  className={`mode-card ${(settings?.privacyMode ?? 'standard') === 'standard' ? 'active' : ''}`}
                  disabled={busy}
                  onClick={() => handleUpdateSettings({ privacyMode: 'standard' })}
                >
                  <span className="mode-card-title">标准脱敏模式（推荐）</span>
                  <span className="mode-card-desc">
                    本地拦截密钥/密码/恢复码/数据库连接串等高危凭据，身份证与银行卡号自动脱敏；普通文件提 OCR 摘要用于精准重命名。
                  </span>
                </button>
                <button
                  className={`mode-card ${settings?.privacyMode === 'strict' ? 'active' : ''}`}
                  disabled={busy}
                  onClick={() => handleUpdateSettings({ privacyMode: 'strict' })}
                >
                  <span className="mode-card-title">严格零正文模式（Strict）</span>
                  <span className="mode-card-desc">
                    所有文件的正文与 OCR 文字一律不出本机，仅将文件名、大小、日期和重复标记提供给模型。
                  </span>
                </button>
              </div>
            </section>

            <section className="settings-section">
              <div className="settings-title">
                <span>🔐 防提示词注入与本地数据</span>
              </div>

              <div className="toggle-row">
                <div>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>安全执行锁（默认开启）</div>
                  <div className="settings-desc">
                    开启后，大模型只能扫描与提案，无法静默执行移动或清理——必须由你在面板点「一键整理」或在终端运行 <code>ordo apply</code>。
                  </div>
                </div>
                <button
                  className={settings?.requireUiApproval !== false ? 'primary-btn' : 'ghost-btn'}
                  disabled={busy}
                  onClick={() =>
                    handleUpdateSettings({ requireUiApproval: !(settings?.requireUiApproval !== false) })
                  }
                >
                  {settings?.requireUiApproval !== false ? '已开启' : '已关闭'}
                </button>
              </div>

              <div className="toggle-row">
                <div>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>清空本地扫描缓存与检索索引</div>
                  <div className="settings-desc">
                    本地数据目录已收紧为仅当前用户可读（0700），可随时一键清空所有扫描快照与历史检索记录。
                  </div>
                </div>
                <button className="danger-btn" disabled={busy} onClick={handleClearCaches}>
                  一键清空
                </button>
              </div>
            </section>
          </>
        )}
      </main>

      {tab === 'plan' && plan && (
        <footer className="footer">
          <div className="safety-note">
            {connected ? '绝不直接删除，清理项仅移入废纸篓，随时可 100% 一键还原。' : '连接中...'}
          </div>
          <div>
            {isApplied && plan.appliedRunId ? (
              <button className="danger-btn" disabled={busy} onClick={() => handleUndo(plan.appliedRunId!)}>
                {busy ? '撤回中...' : '一键撤回本次整理'}
              </button>
            ) : (
              <button
                className="primary-btn"
                disabled={busy || overviewStats.enabledTotal === 0}
                onClick={handleApply}
              >
                {busy ? '执行中...' : `一键整理已选 ${overviewStats.enabledTotal} 项`}
              </button>
            )}
          </div>
        </footer>
      )}

      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <div className="lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-header">
              <strong style={{ fontSize: 13 }}>{lightbox.label}</strong>
              <button className="ghost-btn" onClick={() => setLightbox(null)}>
                关闭
              </button>
            </div>
            {lightbox.loading ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-2)' }}>加载预览图中...</div>
            ) : lightbox.src ? (
              <img className="lightbox-img" src={lightbox.src} alt={lightbox.label} />
            ) : (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-2)' }}>无法生成预览图</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
