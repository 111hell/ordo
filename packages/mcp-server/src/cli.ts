#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPlan, ensureMacHelperBuilt, OrdoStore, pickFolderNative, undoRun } from '@ordo/core';
import { startLocalUiServer } from './localUi.js';
import { renderPlanMarkdown, renderPlanTerminal } from './markdownPlan.js';
import { startStdioServer } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function extractGlobalFlags(argv: string[]) {
  let dataDir: string | undefined;
  let uiHtmlPath: string | undefined;
  let allowModelApply = false;
  let enableAppTools = false;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--ui-html=')) {
      uiHtmlPath = arg.slice('--ui-html='.length);
    } else if (arg === '--ui-html' && argv[i + 1]) {
      uiHtmlPath = argv[++i];
    } else if (arg === '--allow-model-apply') {
      allowModelApply = true;
    } else if (arg === '--ui-host') {
      enableAppTools = true;
    } else {
      positional.push(arg);
    }
  }
  return { dataDir, uiHtmlPath, allowModelApply, enableAppTools, positional };
}

function resolvePackageRoot(): string {
  // Works both from bundled <pkgRoot>/dist/cli.mjs and monorepo <pkgRoot>/packages/mcp-server/dist/cli.js
  if (path.basename(__dirname) === 'dist' && path.basename(path.dirname(__dirname)) === 'mcp-server') {
    return path.resolve(__dirname, '../../..');
  }
  return path.resolve(__dirname, '..');
}

async function copyFileSafe(src: string, dest: string) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
}

function isEphemeralNpxPath(scriptPath: string): boolean {
  const norm = scriptPath.replace(/\\/g, '/').toLowerCase();
  return (
    process.env.ORDO_FORCE_NPX === '1' ||
    norm.includes('/_npx/') ||
    norm.includes('/npm-cache/_npx/') ||
    norm.includes('/pnpm/dlx/') ||
    norm.includes('/dlx-')
  );
}

function resolveMcpLaunchSpec(entryScript: string, extraArgs: string[] = []): {
  command: string;
  args: string[];
  displayCli: string;
} {
  if (isEphemeralNpxPath(entryScript)) {
    return {
      command: 'npx',
      args: ['-y', '@shirleythewe/ordo', ...extraArgs],
      displayCli: 'npx -y @shirleythewe/ordo',
    };
  }
  return {
    command: 'node',
    args: [entryScript, ...extraArgs],
    displayCli: `node "${entryScript}"`,
  };
}

async function runSetup(platform: string | undefined) {
  const pkgRoot = resolvePackageRoot();
  const pluginSrc = path.join(pkgRoot, 'plugin');
  const distCli = path.join(pkgRoot, 'dist', 'cli.mjs');
  const fallbackLauncher = path.join(pkgRoot, 'plugin', 'bin', 'ordo-mcp.mjs');
  let entryScript = distCli;
  try {
    await fs.access(distCli);
  } catch {
    entryScript = fallbackLauncher;
  }

  const agyLaunch = resolveMcpLaunchSpec(entryScript, ['--ui-host']);
  const stdLaunch = resolveMcpLaunchSpec(entryScript);
  const target = (platform ?? '').toLowerCase();

  // Warm up macOS Apple Vision native helper on setup so first scan is instant
  if (process.platform === 'darwin' && target) {
    await ensureMacHelperBuilt();
  }

  if (target === 'agy' || target === 'antigravity') {
    const destDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'ordo');
    try {
      const st = await fs.lstat(destDir);
      if (st.isSymbolicLink()) {
        console.log(`ℹ️ 检测到本地开发软链已存在: ${destDir} -> ${await fs.readlink(destDir)}`);
        console.log('如需覆盖为独立安装，请先移除该软链后再运行 ordo agy。');
        return;
      }
    } catch {
      // does not exist yet
    }

    await fs.mkdir(destDir, { recursive: true });
    await copyFileSafe(path.join(pluginSrc, 'plugin.json'), path.join(destDir, 'plugin.json'));
    await copyFileSafe(path.join(pluginSrc, 'assets', 'logo.svg'), path.join(destDir, 'assets', 'logo.svg'));
    await copyFileSafe(
      path.join(pluginSrc, 'skills', 'ordo-folder', 'SKILL.md'),
      path.join(destDir, 'skills', 'ordo-folder', 'SKILL.md'),
    );

    const mcpConfig = {
      mcpServers: {
        ordo: {
          command: agyLaunch.command,
          args: agyLaunch.args,
        },
      },
    };
    await fs.writeFile(path.join(destDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
    console.log(`✅ 已成功安装 Antigravity (AGY) 插件到: ${destDir}`);
    console.log(`   启动命令: ${agyLaunch.command} ${agyLaunch.args.join(' ')}`);
    console.log('   AGY 会自动热发现 Ordo（无需重启），现在可以在对话或侧边栏直接使用。');
    return;
  }

  if (target === 'pi') {
    console.log(`📦 Pi Coding Agent 接入步骤:
1. 确保已安装 pi-mcp-adapter（pi install npm:pi-mcp-adapter）
2. 在你的 MCP 配置中添加:
${JSON.stringify({ mcpServers: { ordo: { command: stdLaunch.command, args: stdLaunch.args } } }, null, 2)}
3. 可选：将技能文件复制到 ~/.agents/skills/ordo-folder/SKILL.md:
   mkdir -p ~/.agents/skills/ordo-folder && cp "${path.join(pluginSrc, 'skills', 'ordo-folder', 'SKILL.md')}" ~/.agents/skills/ordo-folder/SKILL.md
4. 方案审阅：纯终端直接运行 ordo show [planId] 查看 Markdown 明细；本地有浏览器时也可运行 ordo ui [planId] 打开 Bento 缩略图面板。`);
    return;
  }

  if (target === 'codex') {
    console.log(`📦 OpenAI Codex 接入步骤（不自动修改 ~/.codex 配置，请按需复制）:
1. 在你的 Codex MCP 配置中加入:
[mcp_servers.ordo]
command = ${JSON.stringify(stdLaunch.command)}
args = ${JSON.stringify(stdLaunch.args)}

2. 可选：复制技能指引到共享技能目录:
   mkdir -p ~/.agents/skills/ordo-folder && cp "${path.join(pluginSrc, 'skills', 'ordo-folder', 'SKILL.md')}" ~/.agents/skills/ordo-folder/SKILL.md

3. 补齐可视化面板：Codex 生成方案后，在终端运行 ordo ui [planId] 即可在浏览器打开完整的 Bento 缩略图工作台（或 ordo show [planId] 看 Markdown 明细）。`);
    return;
  }

  if (target === 'claude' || target === 'claude-code') {
    console.log(`📦 Claude Code 接入命令:
  claude mcp add ordo -- ${stdLaunch.displayCli}

💡 方案生成后，运行 ordo ui [planId] 在浏览器打开 Bento 缩略图面板，或运行 ordo show [planId] 查看 Markdown 明细。`);
    return;
  }

  if (target === 'cursor') {
    console.log(`📦 Cursor 接入配置（添加到 ~/.cursor/mcp.json 或项目 .cursor/mcp.json）:
${JSON.stringify({ mcpServers: { ordo: { command: stdLaunch.command, args: stdLaunch.args } } }, null, 2)}

💡 方案生成后，运行 ordo ui [planId] 在浏览器打开 Bento 缩略图面板，或运行 ordo show [planId] 查看 Markdown 明细。`);
    return;
  }

  console.log(`用法: ordo setup <agy|pi|codex|claude|cursor>
  agy      一键安装/更新 Antigravity (AGY) 插件（含可视化 Bento 面板与技能）
  pi       输出 Pi Coding Agent 接入配置与技能安装命令
  codex    输出 OpenAI Codex MCP 配置片段与技能路径
  claude   输出 Claude Code 一键添加命令
  cursor   输出 Cursor mcp.json 配置片段`);
}

function printHelp() {
  console.log(`Ordo (ordo) — 本地优先、防泄密、可撤回的跨平台 AI 文件整理工具

接入 Agent:
  ordo agy | claude | codex | pi | cursor    一键接入对应平台（兼容 npx -y @shirleythewe/ordo <平台>）

常用命令:
  ordo ui [planId] [--port <port>]           在本地浏览器打开 Bento 缩略图工作台（Codex/Cursor/Claude 通用）
  ordo show [planId] [--all] [--md]          终端高颜值树形总览（--md 输出清爽 Markdown，适合 Pi / SSH）
  ordo policy                                查看授权目录白名单、隐私模式与执行锁
  ordo allow <目录 | --pick>                 授权新目录（--pick 呼出系统弹窗）
  ordo disallow <目录>                       撤销目录授权
  ordo strict | standard                     秒切隐私模式（严格零正文 / 标准脱敏）
  ordo lock <on|off>                         开关防注入安全执行锁
  ordo apply <planId>                        人工确认执行方案
  ordo undo [runId]                          撤回整理，有未还原项时退出码为 1，可重试
  ordo clear-cache                           清空本地扫描缓存与检索索引
  ordo [mcp] [--data-dir=<dir>]              作为标准 MCP Server 启动
`);
}

const PLATFORM_ALIASES = new Set(['agy', 'antigravity', 'claude', 'claude-code', 'codex', 'pi', 'cursor']);

async function runCli() {
  const { dataDir, uiHtmlPath, allowModelApply, enableAppTools, positional } = extractGlobalFlags(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || cmd === 'mcp') {
    await startStdioServer({ dataDir, uiHtmlPath, allowModelApply, enableAppTools });
    return;
  }

  if (cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return;
  }

  if (PLATFORM_ALIASES.has(cmd.toLowerCase())) {
    await runSetup(cmd);
    return;
  }

  if (cmd === 'setup') {
    await runSetup(positional[1]);
    return;
  }

  const store = new OrdoStore(dataDir);

  if (cmd === 'ui' || cmd === 'open') {
    let planId: string | undefined;
    let port: number | undefined;
    let openBrowser = true;
    for (let i = 1; i < positional.length; i++) {
      const a = positional[i];
      if (a === '--no-open') {
        openBrowser = false;
      } else if (a === '--port' && positional[i + 1]) {
        port = Number(positional[++i]);
      } else if (a.startsWith('--port=')) {
        port = Number(a.slice('--port='.length));
      } else if (!a.startsWith('-') && !planId) {
        planId = a;
      }
    }
    if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
      throw new Error('无效端口号，请传入 0~65535 之间的整数');
    }
    const handle = await startLocalUiServer({ store, planId, port, openBrowser, uiHtmlPath });
    console.log(`🍱 Ordo 本地可视化工作台已启动: ${handle.url}`);
    console.log('   仅监听本机 127.0.0.1（带会话防伪令牌），按 Ctrl+C 退出。');
    await new Promise<void>((resolve) => {
      const shutdown = () => {
        void handle.close().finally(() => resolve());
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return;
  }

  if (cmd === 'show' || cmd === 'md' || cmd === 'preview') {
    let planId: string | undefined;
    let showAll = false;
    let asMarkdown = cmd === 'md';
    for (let i = 1; i < positional.length; i++) {
      const a = positional[i];
      if (a === '--all' || a === '-a') {
        showAll = true;
      } else if (a === '--md' || a === '--markdown') {
        asMarkdown = true;
      } else if (!a.startsWith('-') && !planId) {
        planId = a;
      }
    }
    const plan = planId ? await store.getPlan(planId) : (await store.listPlans(1))[0] ?? null;
    if (!plan) {
      throw new Error(planId ? `找不到整理方案: ${planId}` : '当前还没有任何整理方案，请先让 Agent 扫描并生成方案。');
    }
    console.log(asMarkdown ? renderPlanMarkdown(plan, { showAll }) : renderPlanTerminal(plan, { showAll }));
    return;
  }

  if (cmd === 'strict' || cmd === 'standard') {
    const next = await store.updateSettings({ privacyMode: cmd });
    console.log(`✅ 隐私模式已切换为: ${cmd === 'strict' ? 'strict（严格零正文）' : 'standard（标准脱敏）'}`);
    console.log(JSON.stringify(next, null, 2));
    return;
  }

  if (cmd === 'lock') {
    const val = positional[1];
    if (val !== 'on' && val !== 'off') {
      console.error('用法: ordo lock <on|off>');
      process.exit(1);
    }
    const next = await store.updateSettings({ requireUiApproval: val === 'on' });
    console.log(`✅ 安全执行锁已${val === 'on' ? '开启' : '关闭'}`);
    console.log(JSON.stringify(next, null, 2));
    return;
  }

  if (cmd === 'policy') {
    const s = await store.getSettings();
    console.log(JSON.stringify({ dataDir: store.dataDir, ...s }, null, 2));
    return;
  }

  if (cmd === 'allow') {
    let target = positional[1];
    if (target === '--pick') {
      const picked = await pickFolderNative();
      if (!picked) {
        console.log('已取消选择。');
        return;
      }
      target = picked;
    }
    if (!target) {
      console.error('请提供要授权的目录路径，或使用 ordo allow --pick');
      process.exit(1);
    }
    const next = await store.addAllowedDir(target);
    console.log(`✅ 已授权目录: ${target}`);
    console.log('当前白名单:', next.allowedDirs.join(', '));
    return;
  }

  if (cmd === 'disallow') {
    const target = positional[1];
    if (!target) {
      console.error('请提供要取消授权的目录路径');
      process.exit(1);
    }
    const next = await store.removeAllowedDir(target);
    console.log(`✅ 已取消授权: ${target}`);
    console.log('当前白名单:', next.allowedDirs.join(', '));
    return;
  }

  if (cmd === 'config') {
    let privacyMode: 'standard' | 'strict' | undefined;
    let requireUiApproval: boolean | undefined;
    for (let i = 1; i < positional.length; i++) {
      if (positional[i] === '--privacy' && positional[i + 1]) {
        const val = positional[++i];
        if (val !== 'standard' && val !== 'strict') {
          throw new Error('--privacy 仅支持 standard 或 strict');
        }
        privacyMode = val;
      } else if (positional[i] === '--execution-lock' && positional[i + 1]) {
        const val = positional[++i];
        if (val !== 'on' && val !== 'off') {
          throw new Error('--execution-lock 仅支持 on 或 off');
        }
        requireUiApproval = val === 'on';
      }
    }
    const next = await store.updateSettings({ privacyMode, requireUiApproval });
    console.log('✅ 配置已更新:', JSON.stringify(next, null, 2));
    return;
  }

  if (cmd === 'apply') {
    const planId = positional[1];
    if (!planId) {
      console.error('请提供 planId，例如: ordo apply plan_xxx');
      process.exit(1);
    }
    const run = await applyPlan(store, planId);
    console.log(`✅ 整理完成 (runId: ${run.runId})：成功 ${run.operations.length} 项，失败 ${run.errors.length} 项。`);
    if (run.errors.length > 0) {
      console.error('失败明细:', JSON.stringify(run.errors, null, 2));
    }
    console.log(`如需还原请运行: ordo undo ${run.runId}`);
    return;
  }

  if (cmd === 'undo') {
    let runId = positional[1];
    if (!runId) {
      const runs = await store.listRuns(20);
      const latest = runs.find((r) => r.status === 'applied');
      if (!latest) throw new Error('没有找到可撤回的整理记录');
      runId = latest.runId;
    }
    const res = await undoRun(store, runId);
    if (res.errors.length) {
      console.error(`已还原 ${res.restoredCount} 项，${res.errors.length} 项未撤回。${res.errors[0].error}`);
      console.error(`处理后可用相同参数重试，记录 ID 为 ${res.runId}`);
      process.exitCode = 1;
      return;
    }
    console.log(`✅ 已撤回 (${res.runId})：原路还原 ${res.restoredCount} 个文件，清理空目录 ${res.removedDirsCount} 个。`);
    return;
  }

  if (cmd === 'clear-cache') {
    const res = await store.clearCachesAndHistory();
    console.log(`✅ 已清理扫描缓存 ${res.clearedScans} 份，历史索引${res.clearedHistory ? '已清空' : '本为空'}。`);
    return;
  }

  console.error(`未知子命令: ${cmd}`);
  printHelp();
  process.exit(1);
}

runCli().catch((err) => {
  console.error('[ordo] error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
