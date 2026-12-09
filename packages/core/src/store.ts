import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertSafeTargetDirBase, expandUserPath, getDefaultAllowedDirs } from './guard.js';
import type { ArchiveIndexEntry, PrivacyMode, RunRecord, ScanResult, TidyPlan, TidySettings } from './types.js';

export class TidyStore {
  readonly dataDir: string;
  private readonly scansDir: string;
  private readonly plansDir: string;
  private readonly runsDir: string;
  private readonly historyFile: string;
  private readonly settingsFile: string;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ? path.resolve(dataDir) : path.join(os.homedir(), '.tidyplace');
    this.scansDir = path.join(this.dataDir, 'scans');
    this.plansDir = path.join(this.dataDir, 'plans');
    this.runsDir = path.join(this.dataDir, 'runs');
    this.historyFile = path.join(this.dataDir, 'history.json');
    this.settingsFile = path.join(this.dataDir, 'settings.json');
  }

  private async ensureDirs(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.scansDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.plansDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.runsDir, { recursive: true, mode: 0o700 });
  }

  private async atomicWriteJson(filePath: string, data: unknown): Promise<void> {
    await this.ensureDirs();
    const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, filePath);
  }

  private async readJsonSafe<T>(filePath: string): Promise<T | null> {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private dirKey(targetDir: string): string {
    return crypto.createHash('sha1').update(path.resolve(targetDir)).digest('hex').slice(0, 16);
  }

  async getSettings(): Promise<TidySettings> {
    const saved = await this.readJsonSafe<Partial<TidySettings>>(this.settingsFile);
    const defaults: TidySettings = {
      allowedDirs: getDefaultAllowedDirs(),
      privacyMode: 'standard',
      requireUiApproval: true,
      updatedAt: new Date().toISOString(),
    };
    if (!saved) return defaults;
    return {
      allowedDirs: Array.isArray(saved.allowedDirs) && saved.allowedDirs.length > 0 ? saved.allowedDirs : defaults.allowedDirs,
      privacyMode: saved.privacyMode === 'strict' ? 'strict' : 'standard',
      requireUiApproval: typeof saved.requireUiApproval === 'boolean' ? saved.requireUiApproval : true,
      updatedAt: saved.updatedAt ?? defaults.updatedAt,
    };
  }

  async updateSettings(patch: {
    privacyMode?: PrivacyMode;
    requireUiApproval?: boolean;
  }): Promise<TidySettings> {
    const cur = await this.getSettings();
    const next: TidySettings = {
      ...cur,
      privacyMode: patch.privacyMode ?? cur.privacyMode,
      requireUiApproval: typeof patch.requireUiApproval === 'boolean' ? patch.requireUiApproval : cur.requireUiApproval,
      updatedAt: new Date().toISOString(),
    };
    await this.atomicWriteJson(this.settingsFile, next);
    return next;
  }

  async addAllowedDir(inputPath: string): Promise<TidySettings> {
    const resolved = await assertSafeTargetDirBase(inputPath);
    const cur = await this.getSettings();
    const set = new Set(cur.allowedDirs.map((d) => path.resolve(d)));
    set.add(resolved);
    const next: TidySettings = {
      ...cur,
      allowedDirs: Array.from(set),
      updatedAt: new Date().toISOString(),
    };
    await this.atomicWriteJson(this.settingsFile, next);
    return next;
  }

  async removeAllowedDir(inputPath: string): Promise<TidySettings> {
    const expanded = expandUserPath(inputPath);
    let targetReal = expanded;
    try {
      targetReal = await fs.realpath(expanded);
    } catch {
      // Directory may have been deleted; fall back to expanded path
    }
    const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const targetCandidates = new Set([norm(expanded), norm(targetReal)]);

    const cur = await this.getSettings();
    const filtered: string[] = [];
    for (const d of cur.allowedDirs) {
      const resolvedD = path.resolve(d);
      let realD = resolvedD;
      try {
        realD = await fs.realpath(resolvedD);
      } catch {
        // ignore missing dir
      }
      if (!targetCandidates.has(norm(resolvedD)) && !targetCandidates.has(norm(realD))) {
        filtered.push(d);
      }
    }
    if (filtered.length === cur.allowedDirs.length) {
      throw new Error(`白名单中未找到该目录: ${inputPath}`);
    }
    if (filtered.length === 0) {
      throw new Error('至少保留一个已授权目录');
    }
    const next: TidySettings = {
      ...cur,
      allowedDirs: filtered,
      updatedAt: new Date().toISOString(),
    };
    await this.atomicWriteJson(this.settingsFile, next);
    return next;
  }

  async clearCachesAndHistory(): Promise<{ clearedScans: number; clearedHistory: boolean }> {
    await this.ensureDirs();
    let clearedScans = 0;
    try {
      const scanFiles = await fs.readdir(this.scansDir);
      for (const f of scanFiles) {
        if (f.endsWith('.json')) {
          await fs.unlink(path.join(this.scansDir, f));
          clearedScans += 1;
        }
      }
    } catch {
      // ignore
    }
    let clearedHistory = false;
    try {
      await fs.unlink(this.historyFile);
      clearedHistory = true;
    } catch {
      // ignore
    }
    return { clearedScans, clearedHistory };
  }

  async saveScan(scan: ScanResult): Promise<void> {
    const filePath = path.join(this.scansDir, `${this.dirKey(scan.targetDir)}.json`);
    const prev = await this.readJsonSafe<ScanResult>(filePath);
    const knownSensitive: Record<string, { level: 'high' | 'medium'; reasons: string[] }> = {
      ...(prev?.knownSensitive ?? {}),
    };
    for (const item of scan.items) {
      if (item.sensitive && item.sensitiveLevel) {
        knownSensitive[item.relativePath] = {
          level: item.sensitiveLevel,
          reasons: item.sensitiveReasons ?? [],
        };
      } else {
        delete knownSensitive[item.relativePath];
      }
    }
    await this.atomicWriteJson(filePath, { ...scan, knownSensitive });
  }

  async getLatestScan(targetDir: string): Promise<ScanResult | null> {
    const filePath = path.join(this.scansDir, `${this.dirKey(targetDir)}.json`);
    return this.readJsonSafe<ScanResult>(filePath);
  }

  async savePlan(plan: TidyPlan): Promise<void> {
    const filePath = path.join(this.plansDir, `${plan.planId}.json`);
    await this.atomicWriteJson(filePath, plan);
  }

  async getPlan(planId: string): Promise<TidyPlan | null> {
    const safeId = path.basename(planId);
    const filePath = path.join(this.plansDir, `${safeId}.json`);
    return this.readJsonSafe<TidyPlan>(filePath);
  }

  async listPlans(limit = 20): Promise<TidyPlan[]> {
    await this.ensureDirs();
    const files = await fs.readdir(this.plansDir);
    const plans: TidyPlan[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const p = await this.readJsonSafe<TidyPlan>(path.join(this.plansDir, file));
      if (p) plans.push(p);
    }
    plans.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return plans.slice(0, limit);
  }

  async saveRun(run: RunRecord): Promise<void> {
    const filePath = path.join(this.runsDir, `${run.runId}.json`);
    await this.atomicWriteJson(filePath, run);
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const safeId = path.basename(runId);
    const filePath = path.join(this.runsDir, `${safeId}.json`);
    return this.readJsonSafe<RunRecord>(filePath);
  }

  async listRuns(limit = 20): Promise<RunRecord[]> {
    await this.ensureDirs();
    const files = await fs.readdir(this.runsDir);
    const runs: RunRecord[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const r = await this.readJsonSafe<RunRecord>(path.join(this.runsDir, file));
      if (r) runs.push(r);
    }
    runs.sort((a, b) => Date.parse(b.appliedAt) - Date.parse(a.appliedAt));
    return runs.slice(0, limit);
  }

  async appendHistory(entries: ArchiveIndexEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const existing = (await this.readJsonSafe<ArchiveIndexEntry[]>(this.historyFile)) ?? [];
    const merged = [...entries, ...existing].slice(0, 5000);
    await this.atomicWriteJson(this.historyFile, merged);
  }

  async markHistoryUndone(runId: string): Promise<void> {
    const existing = (await this.readJsonSafe<ArchiveIndexEntry[]>(this.historyFile)) ?? [];
    let changed = false;
    for (const entry of existing) {
      if (entry.runId === runId && !entry.undone) {
        entry.undone = true;
        changed = true;
      }
    }
    if (changed) {
      await this.atomicWriteJson(this.historyFile, existing);
    }
  }

  async searchHistory(query: string, limit = 20): Promise<ArchiveIndexEntry[]> {
    const existing = (await this.readJsonSafe<ArchiveIndexEntry[]>(this.historyFile)) ?? [];
    const tokens = query
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const active = existing.filter((e) => !e.undone);
    if (tokens.length === 0) {
      return active.slice(0, limit);
    }

    const scored = active
      .map((entry) => {
        const haystack = [
          entry.originalName,
          entry.fromAbsPath,
          entry.toAbsPath,
          entry.snippet ?? '',
          entry.reason,
        ]
          .join(' ')
          .toLowerCase();
        let hits = 0;
        for (const tok of tokens) {
          if (haystack.includes(tok)) hits += 1;
        }
        return { entry, hits };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits || Date.parse(b.entry.appliedAt) - Date.parse(a.entry.appliedAt));

    return scored.slice(0, limit).map((x) => x.entry);
  }
}
