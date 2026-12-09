import type { OrdoPlan, PlanItem } from '@ordo/core';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

function displayWidth(str: string): number {
  let width = 0;
  for (const ch of stripAnsi(str)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0xfe0f || cp === 0x200d) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

function truncateWidth(str: string, maxWidth: number): string {
  if (displayWidth(str) <= maxWidth) return str;
  if (maxWidth <= 1) return '…';
  let cur = '';
  let w = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0) ?? 0;
    const cw = cp === 0xfe0f || cp === 0x200d ? 0 : isWideCodePoint(cp) ? 2 : 1;
    if (w + cw > maxWidth - 1) break;
    cur += ch;
    w += cw;
  }
  return `${cur}…`;
}

function padRightWidth(str: string, targetWidth: number): string {
  const w = displayWidth(str);
  return w >= targetWidth ? str : `${str}${' '.repeat(targetWidth - w)}`;
}

function padLeftWidth(str: string, targetWidth: number): string {
  const w = displayWidth(str);
  return w >= targetWidth ? str : `${' '.repeat(targetWidth - w)}${str}`;
}

function shortenHome(absPath: string): string {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home && absPath.startsWith(home)) {
    return `~${absPath.slice(home.length)}`;
  }
  return absPath;
}

function makeColors(useColor: boolean) {
  const wrap = (open: string, close = '\x1b[0m') => (s: string) => (useColor ? `${open}${s}${close}` : s);
  return {
    bold: wrap('\x1b[1m'),
    dim: wrap('\x1b[2m'),
    cyan: wrap('\x1b[36m'),
    blue: wrap('\x1b[34m'),
    brightBlue: wrap('\x1b[94m'),
    green: wrap('\x1b[32m'),
    yellow: wrap('\x1b[33m'),
    red: wrap('\x1b[31m'),
    magenta: wrap('\x1b[35m'),
    gray: wrap('\x1b[90m'),
    bgBlueWhite: wrap('\x1b[44;97;1m'),
    bgAmberDark: wrap('\x1b[43;30;1m'),
    bgGreenDark: wrap('\x1b[42;30;1m'),
    bgGrayWhite: wrap('\x1b[100;97;1m'),
  };
}

function buildGroups(moveItems: PlanItem[]): Array<{ dir: string; items: PlanItem[]; totalBytes: number; enabledCount: number }> {
  const map = new Map<string, PlanItem[]>();
  for (const item of moveItems) {
    const key = item.targetSubdir || '原地重命名';
    const arr = map.get(key) ?? [];
    arr.push(item);
    map.set(key, arr);
  }
  return Array.from(map.entries())
    .map(([dir, items]) => ({
      dir,
      items,
      totalBytes: items.reduce((acc, i) => acc + i.sizeBytes, 0),
      enabledCount: items.filter((i) => i.enabled).length,
    }))
    .sort((a, b) => b.items.length - a.items.length);
}

/**
 * Clean, modern Bento-in-Terminal renderer for Pi / CLI / SSH users.
 * Zero wrapping Markdown tables, CJK-aligned columns, proportional folder bars, and crisp tree layout.
 */
export function renderPlanTerminal(
  plan: OrdoPlan,
  options: { showAll?: boolean; maxPerGroup?: number; color?: boolean; width?: number } = {},
): string {
  const useColor =
    options.color ??
    (process.env.NO_COLOR === undefined &&
      (process.env.FORCE_COLOR === '1' || Boolean(process.stdout.isTTY)));
  const c = makeColors(useColor);
  const cols = Math.min(96, Math.max(66, options.width ?? (process.stdout.columns || 84)));
  const innerW = cols - 4;
  const maxRows = options.showAll ? Number.POSITIVE_INFINITY : (options.maxPerGroup ?? 5);

  const moveItems = plan.items.filter((i) => i.action === 'move');
  const trashItems = plan.items.filter((i) => i.action === 'trash');
  const keepItems = plan.items.filter((i) => i.action === 'keep');
  const enabledMove = moveItems.filter((i) => i.enabled).length;
  const enabledTrash = trashItems.filter((i) => i.enabled).length;
  const sensitiveItems = plan.items.filter((i) => i.sensitive);
  const groups = buildGroups(moveItems);

  const lines: string[] = [];

  // 1. Rounded Header Card
  const badge =
    plan.status === 'applied'
      ? c.bgGreenDark(' APPLIED ')
      : plan.status === 'undone'
        ? c.bgGrayWhite(' UNDONE ')
        : c.bgAmberDark(' DRAFT ');

  const titleLeft = `${c.bgBlueWhite(' O ')} ${c.bold('Ordo')} ${c.dim('·')} ${c.cyan(shortenHome(plan.targetDir))}`;
  const titleGap = Math.max(1, innerW - displayWidth(titleLeft) - displayWidth(badge));
  const topBorder = c.gray(`╭${'─'.repeat(cols - 2)}╮`);
  const midBorder = c.gray(`├${'─'.repeat(cols - 2)}┤`);
  const botBorder = c.gray(`╰${'─'.repeat(cols - 2)}╯`);
  const boxRow = (content: string) => {
    const pad = Math.max(0, innerW - displayWidth(content));
    return `${c.gray('│')} ${content}${' '.repeat(pad)} ${c.gray('│')}`;
  };

  lines.push('');
  lines.push(topBorder);
  lines.push(boxRow(`${titleLeft}${' '.repeat(titleGap)}${badge}`));
  lines.push(boxRow(c.dim(truncateWidth(plan.summary, innerW))));
  lines.push(midBorder);

  const statParts = [
    `${c.brightBlue(c.bold(String(enabledMove)))}${c.dim(`/${moveItems.length}`)} 归类`,
    `${c.red(c.bold(String(enabledTrash)))}${c.dim(`/${trashItems.length}`)} 废纸篓`,
    `${c.gray(c.bold(String(keepItems.length)))} 保留`,
  ];
  if (sensitiveItems.length > 0) {
    statParts.push(`${c.yellow(c.bold(`${sensitiveItems.length} 隐私拦截`))}`);
  }
  const idRight = c.dim(plan.planId);
  const statsLeft = statParts.join(c.dim('  ·  '));
  const statsGap = Math.max(2, innerW - displayWidth(statsLeft) - displayWidth(idRight));
  if (displayWidth(statsLeft) + displayWidth(idRight) + 2 <= innerW) {
    lines.push(boxRow(`${statsLeft}${' '.repeat(statsGap)}${idRight}`));
  } else {
    lines.push(boxRow(statsLeft));
    lines.push(boxRow(c.dim(`ID: ${plan.planId}`)));
  }
  lines.push(botBorder);

  // 2. Proportional Folder Overview Bars (Bento-at-a-glance!)
  if (groups.length > 0) {
    lines.push('');
    lines.push(` ${c.bold('目录分布')} ${c.dim(`(${groups.length} 个目标目录 · 共 ${moveItems.length} 个文件)`)}`);
    const maxCount = Math.max(...groups.map((g) => g.items.length), 1);
    const barMaxWidth = Math.min(22, Math.max(10, cols - 56));
    const palette = [c.brightBlue, c.cyan, c.magenta, c.green, c.yellow];

    groups.forEach((g, idx) => {
      const colorFn = palette[idx % palette.length];
      const nameCol = padRightWidth(truncateWidth(g.dir, 20), 20);
      const barLen = Math.max(1, Math.round((g.items.length / maxCount) * barMaxWidth));
      const bar = colorFn('█'.repeat(barLen)) + c.gray('░'.repeat(barMaxWidth - barLen));
      const countCol = padLeftWidth(`${g.enabledCount}/${g.items.length}`, 9);
      const sizeCol = padLeftWidth(formatBytes(g.totalBytes), 9);
      lines.push(`   ${c.bold(nameCol)}  ${bar}  ${c.bold(countCol)} ${c.dim(sizeCol)}`);
    });
  }

  // 3. Clean Tree Detail per Folder (CJK-aligned, zero table wrapping!)
  const nameBudget = Math.max(28, cols - 28);
  for (const g of groups) {
    lines.push('');
    lines.push(
      ` ${c.cyan('▸')} ${c.bold(g.dir)}  ${c.dim(`${g.enabledCount}/${g.items.length} 项 · ${formatBytes(g.totalBytes)}`)}`,
    );
    const visible = g.items.slice(0, maxRows);
    const remaining = g.items.length - visible.length;

    visible.forEach((it, i) => {
      const isLast = i === visible.length - 1 && remaining === 0;
      const branch = c.gray(isLast ? '└─' : '├─');
      const check = it.enabled ? c.green('✓') : c.gray('○');
      const sizeText = c.dim(padLeftWidth(formatBytes(it.sizeBytes), 8));
      const renamed = it.targetName !== it.sourceRelPath;

      if (renamed) {
        const half = Math.max(14, Math.floor((nameBudget - 5) / 2));
        const label = `${c.dim(truncateWidth(it.sourceRelPath, half))} ${c.gray('→')} ${c.green(truncateWidth(it.targetName, half))}`;
        const pad = Math.max(1, nameBudget - displayWidth(label));
        lines.push(`   ${branch} ${check} ${label}${' '.repeat(pad)} ${sizeText}`);
      } else {
        const label = padRightWidth(truncateWidth(it.sourceRelPath, nameBudget), nameBudget);
        lines.push(`   ${branch} ${check} ${label} ${sizeText}`);
      }
    });

    if (remaining > 0) {
      lines.push(`   ${c.gray('└─')} ${c.dim(`… 其余 ${remaining} 项已折叠（运行 ordo show ${plan.planId} --all 展开）`)}`);
    }
  }

  // 4. Trash section
  if (trashItems.length > 0) {
    const trashBytes = trashItems.reduce((acc, i) => acc + i.sizeBytes, 0);
    lines.push('');
    lines.push(
      ` ${c.red('▸')} ${c.bold('移入废纸篓')}  ${c.dim(`${enabledTrash}/${trashItems.length} 已勾选 · ${formatBytes(trashBytes)} · 100% 可撤回`)}`,
    );
    const visible = trashItems.slice(0, maxRows);
    const remaining = trashItems.length - visible.length;
    visible.forEach((it, i) => {
      const isLast = i === visible.length - 1 && remaining === 0;
      const branch = c.gray(isLast ? '└─' : '├─');
      const check = it.enabled ? c.red('✓') : c.gray('○');
      const fname = padRightWidth(truncateWidth(it.sourceRelPath, Math.min(34, nameBudget)), Math.min(34, nameBudget));
      const sizeText = c.dim(padLeftWidth(formatBytes(it.sizeBytes), 8));
      const reasonMax = Math.max(12, cols - 54);
      const reason = c.dim(truncateWidth(it.reason, reasonMax));
      lines.push(`   ${branch} ${check} ${fname} ${sizeText}  ${reason}`);
    });
    if (remaining > 0) {
      lines.push(`   ${c.gray('└─')} ${c.dim(`… 其余 ${remaining} 项已折叠`)}`);
    }
  }

  // 5. Protected / Kept section (sort sensitive-guarded items to the top!)
  if (keepItems.length > 0) {
    const sortedKeep = [...keepItems].sort((a, b) => Number(Boolean(b.sensitive)) - Number(Boolean(a.sensitive)));
    lines.push('');
    lines.push(
      ` ${c.yellow('▸')} ${c.bold('保留原地不动')}  ${c.dim(`${keepItems.length} 项${sensitiveItems.length > 0 ? `（含 ${sensitiveItems.length} 项本地隐私守卫保护）` : ''}`)}`,
    );
    const visible = sortedKeep.slice(0, maxRows);
    const remaining = sortedKeep.length - visible.length;
    visible.forEach((it, i) => {
      const isLast = i === visible.length - 1 && remaining === 0;
      const branch = c.gray(isLast ? '└─' : '├─');
      const icon = it.sensitive ? c.yellow('!') : c.gray('·');
      const fname = padRightWidth(truncateWidth(it.sourceRelPath, Math.min(34, nameBudget)), Math.min(34, nameBudget));
      const note = it.sensitive
        ? c.yellow(truncateWidth(`隐私保护: ${it.sensitiveReasons?.join('、') || '敏感凭据'}`, Math.max(14, cols - 48)))
        : c.dim(truncateWidth(it.reason, Math.max(14, cols - 48)));
      lines.push(`   ${branch} ${icon} ${fname}  ${note}`);
    });
    if (remaining > 0) {
      lines.push(`   ${c.gray('└─')} ${c.dim(`… 其余 ${remaining} 项已折叠（--all 查看全部）`)}`);
    }
  }

  // 6. Clean Footer Command Bar (strictly column-aligned!)
  const footerRows: Array<[string, string]> = [
    [`${c.cyan('ordo ui')} ${c.dim(plan.planId)}`, '浏览器打开 Bento 缩略图工作台'],
    ...(plan.status !== 'applied'
      ? [[`${c.green('ordo apply')} ${c.dim(plan.planId)}`, '终端直接确认执行本方案'] as [string, string]]
      : []),
    [`${c.yellow('ordo undo')}${plan.appliedRunId ? ` ${c.dim(plan.appliedRunId)}` : ''}`, '100% 一键原路撤回'],
  ];
  const cmdColW = Math.max(...footerRows.map(([cmd]) => displayWidth(cmd))) + 2;
  lines.push('');
  lines.push(topBorder);
  for (const [cmd, desc] of footerRows) {
    lines.push(boxRow(`${padRightWidth(cmd, cmdColW)}${c.dim(desc)}`));
  }
  lines.push(botBorder);
  lines.push('');

  return lines.join('\n');
}

/**
 * Compact, readable Markdown summary (for `--md` flag or pasting into Markdown-based agents like Pi).
 * Uses bullet trees + short truncated names instead of wide wrapping Markdown tables.
 */
export function renderPlanMarkdown(plan: OrdoPlan, options: { showAll?: boolean; maxPerGroup?: number } = {}): string {
  const maxRows = options.showAll ? Number.POSITIVE_INFINITY : (options.maxPerGroup ?? 8);
  const moveItems = plan.items.filter((i) => i.action === 'move');
  const trashItems = plan.items.filter((i) => i.action === 'trash');
  const keepItems = plan.items.filter((i) => i.action === 'keep');
  const enabledMove = moveItems.filter((i) => i.enabled).length;
  const enabledTrash = trashItems.filter((i) => i.enabled).length;
  const sensitiveCount = plan.items.filter((i) => i.sensitive).length;
  const groups = buildGroups(moveItems);

  const lines: string[] = [];
  lines.push(`### Ordo 整理方案 · \`${plan.planId}\``);
  lines.push('');
  lines.push(
    `> **${shortenHome(plan.targetDir)}** · 归类 **${enabledMove}/${moveItems.length}** · 废纸篓 **${enabledTrash}/${trashItems.length}** · 保留 **${keepItems.length}**${
      sensitiveCount > 0 ? ` · 🛡️ 隐私保护 **${sensitiveCount}**` : ''
    }`,
  );
  lines.push('');

  for (const g of groups) {
    lines.push(`- **📂 ${g.dir}** (${g.enabledCount}/${g.items.length} · ${formatBytes(g.totalBytes)})`);
    const visible = g.items.slice(0, maxRows);
    for (const it of visible) {
      const box = it.enabled ? '[x]' : '[ ]';
      const src = truncateWidth(it.sourceRelPath, 42);
      const dst = it.targetName !== it.sourceRelPath ? ` → \`${truncateWidth(it.targetName, 42)}\`` : '';
      lines.push(`  - ${box} \`${src}\`${dst} _(${formatBytes(it.sizeBytes)})_`);
    }
    if (g.items.length > visible.length) {
      lines.push(`  - _… 其余 ${g.items.length - visible.length} 项（\`ordo show ${plan.planId} --all\` 查看全部）_`);
    }
  }

  if (trashItems.length > 0) {
    lines.push(`- **🗑️ 移入废纸篓** (${enabledTrash}/${trashItems.length})`);
    for (const it of trashItems.slice(0, maxRows)) {
      const box = it.enabled ? '[x]' : '[ ]';
      lines.push(`  - ${box} \`${truncateWidth(it.sourceRelPath, 42)}\` _(${formatBytes(it.sizeBytes)} · ${it.reason})_`);
    }
  }

  if (keepItems.length > 0) {
    lines.push(`- **🔒 保留不动** (${keepItems.length})`);
    for (const it of keepItems.slice(0, maxRows)) {
      const badge = it.sensitive ? '🛡️ ' : '';
      lines.push(`  - ${badge}\`${truncateWidth(it.sourceRelPath, 42)}\` — ${it.reason}`);
    }
    if (keepItems.length > maxRows) {
      lines.push(`  - _… 其余 ${keepItems.length - maxRows} 项_`);
    }
  }

  lines.push('');
  lines.push('```bash');
  lines.push(`ordo ui ${plan.planId}       # 浏览器打开 Bento 缩略图面板`);
  if (plan.status !== 'applied') {
    lines.push(`ordo apply ${plan.planId}    # 确认执行整理`);
  }
  lines.push(`ordo undo                    # 100% 一键撤回`);
  lines.push('```');

  return lines.join('\n');
}
