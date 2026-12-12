<div align="center">

<img src="./plugin/assets/logo.svg" width="76" height="76" alt="Ordo logo" />

<h1>Ordo</h1>

<p><strong>本地优先、防泄密、可 100% 撤回的跨平台 AI 文件整理插件。</strong><br/>
<em>Ordo ab Chao（于混沌中生秩序）</em>—— 3 秒把混乱的 <code>~/Downloads</code> 整理成清晰目录，无需额外 API Key、敏感密钥 0 字节出本机、随时一键反悔。</p>

<p>
  <a href="https://github.com/111hell/ordo/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/111hell/ordo/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/@shirleythewe/ordo"><img src="https://img.shields.io/npm/v/%40shirleythewe%2Fordo?style=flat-square&color=2563EB" alt="npm" /></a>
  <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows%20%7C%20Linux-0f172a?style=flat-square" alt="OS" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10B981?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#快速开始">快速开始</a> · <a href="#安全与工作原理">安全架构</a> · <a href="#常用-cli">CLI</a> · <a href="#系统支持">平台支持</a>
</p>

<br/>

<img src="./docs/preview-zh.png" width="920" alt="Ordo Bento 鸟瞰预览界面" />

</div>

<br/>

## 为什么是 Ordo

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>⚡ 零额外费用，通吃主流 Agent</strong><br/>
      离线 OCR、PDF 提取与 SHA256 去重全部本机完成，直接借用你当前对话的大模型 —— 支持 <strong>AGY、Pi、Codex、Claude Code、Cursor</strong>。
    </td>
    <td width="50%" valign="top">
      <strong>🍱 3 秒拍板的 Bento 鸟瞰面板</strong><br/>
      告别百行表单长滚动。一屏卡片总览全局（4 格缩略图拼贴 + 整组开关），按需钻取截图图墙，并支持 300+ 文件超大目录分批续扫。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>🛡️ 本地隐私与凭据硬拦截</strong><br/>
      云密钥、私钥、密码、数据库连接串、恢复码 —— <em>包括截屏 OCR 扫出来的密钥</em> —— 全部在本地拦截，<strong>0 字节传给模型</strong>；证件号自动脱敏；支持一键切<strong>严格零正文模式</strong>。
    </td>
    <td width="50%" valign="top">
      <strong>🔐 防注入执行锁 + 100% 一键撤回</strong><br/>
      仅放行白名单目录（默认 <code>~/Downloads</code>、<code>~/Desktop</code>），硬保护 Git 仓库与符号链接；AI 只提案、人点确认才动手；绝不 <code>rm</code>，随时原路还原。
    </td>
  </tr>
</table>

<br/>

## 快速开始

全局装一次即可随手敲 `ordo` *（也可免安装直接跑 `npx -y @shirleythewe/ordo <平台>`）*：

```bash
npm i -g @shirleythewe/ordo

ordo agy      # Antigravity（自动安装 Bento 可视化面板与技能）
ordo claude   # Claude Code
ordo codex    # OpenAI Codex
ordo pi       # Pi Coding Agent
ordo cursor   # Cursor
```

接入后直接对你的 Agent 说一句：

> **「用 Ordo 扫描 `~/Downloads`，先给我原地整理方案。」**

<br/>

## 安全与工作原理

```mermaid
flowchart LR
  A["目标文件夹<br/>(仅限白名单授权)"] --> B["本地扫描引擎<br/>离线 OCR · PDF · 去重"]
  B --> C{"🛡️ 本地隐私守卫<br/>(不出本机)"}
  C -- "高危凭据 / 密钥" --> D["本地直接拦截<br/>0 字节传给模型"]
  C -- "安全元数据 / 脱敏摘要" --> E["当前 Agent 大模型<br/>(AGY / Pi / Codex / Claude)"]
  E --> F["🍱 Bento 可视化确认<br/>🔐 防注入执行锁"]
  F -- "人工点击确认" --> G["原地归类重命名<br/>+ 100% 一键撤回"]
```

<br/>

## 常用 CLI

安全策略与目录授权**永远不能被大模型修改**，仅能由你在面板或终端操作：

```bash
ordo ui [planId]                 # 浏览器打开 Bento 缩略图工作台（Codex/Cursor/Claude 通用）
ordo show [planId] [--all]       # 终端查看 Markdown 整理明细表（适合 Pi / SSH）
ordo policy                      # 查看已授权目录、隐私模式与执行锁
ordo allow ~/Documents/杂物      # 授权新目录（或 ordo allow --pick 呼出系统弹窗）
ordo strict                      # 秒切隐私模式：strict（零正文）| standard（脱敏）
ordo lock on                     # 防提示词注入执行锁：on | off
ordo apply <planId>              # 终端直接确认执行
ordo undo [runId]                # 撤回整理。未全部还原时退出码为 1，可用同一 runId 重试。
```

<br/>

## 系统支持

| 系统 | 离线 OCR / PDF / 缩略图 | 安全清理与目录选择 | 验证状态 |
| --- | --- | --- | --- |
| **macOS** | Apple Vision + PDFKit + ImageIO | 系统废纸篓 + 访达弹窗 | 真机深度实测 |
| **Windows** | `Windows.Media.Ocr` + `unpdf` + `System.Drawing` | `_待清理/` + 原生弹窗 | CI 验证通过（欢迎反馈） |
| **Linux** | `tesseract`（可选）+ `unpdf` | `_待清理/` + `zenity`/`kdialog` | CI 验证通过（欢迎反馈） |

<details>
<summary><strong>源码构建与红队 E2E 测试</strong></summary>

```bash
git clone https://github.com/111hell/ordo.git && cd ordo
pnpm install && pnpm run build && npm link
pnpm run test:e2e
```

</details>

<br/>

<div align="center">
  <sub>MIT License · 愿每个下载目录都能重回清爽。</sub>
</div>
