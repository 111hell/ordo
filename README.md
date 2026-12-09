<div align="center">

<img src="./plugin/assets/logo.svg" width="76" height="76" alt="TidyPlace logo" />

<h1>TidyPlace</h1>

<p><strong>Local-first, privacy-guarded AI file organizer for your coding agents.</strong><br/>
Turn a chaotic <code>~/Downloads</code> into clean folders in 3 seconds — zero extra API keys, zero leaked secrets, 100% undoable.</p>

<p>
  <a href="https://github.com/111hell/tidyplace/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/111hell/tidyplace/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/tidyplace"><img src="https://img.shields.io/npm/v/tidyplace?style=flat-square&color=2563EB" alt="npm" /></a>
  <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows%20%7C%20Linux-0f172a?style=flat-square" alt="OS" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10B981?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#quick-start">Quick Start</a> · <a href="#how-it-works">Security Flow</a> · <a href="#cli">CLI</a> · <a href="#platform-support">Platforms</a>
</p>

<br/>

<img src="./docs/preview-en.png" width="920" alt="TidyPlace Bento Overview UI" />

</div>

<br/>

## Why TidyPlace

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>⚡ Zero Extra API Keys</strong><br/>
      Runs offline OCR, PDF extraction, and SHA256 deduplication locally, then borrows the LLM inside whichever agent you already use — <strong>AGY, Pi, Codex, Claude Code, or Cursor</strong>.
    </td>
    <td width="50%" valign="top">
      <strong>🍱 3-Second Bento Review</strong><br/>
      No endless 100-row forms. Scan your whole folder on one screen with 4-slot thumbnail collages, per-folder toggles, gallery wall, and batched pagination for 300+ files.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>🛡️ Local Secret Interception</strong><br/>
      Cloud keys, private keys, DB URLs, passwords, and recovery codes — <em>even inside screenshot OCR</em> — are blocked locally with <strong>0 bytes sent to the LLM</strong>. Personal IDs are masked; optional <strong>Strict</strong> mode sends zero file content.
    </td>
    <td width="50%" valign="top">
      <strong>🔐 Execution Lock & 100% Undo</strong><br/>
      Allowlist-only (<code>~/Downloads</code> & <code>~/Desktop</code> by default), symlink & Git repo protection, anti-prompt-injection lock (AI proposes, human confirms), never runs <code>rm</code>, 1-click full rollback.
    </td>
  </tr>
</table>

<br/>

## Quick Start

Install once to use `tidy` anywhere *(or run zero-install with `npx -y tidyplace <agent>`)*:

```bash
npm i -g tidyplace

tidy agy      # Antigravity (installs Bento visual UI + skill automatically)
tidy claude   # Claude Code
tidy codex    # OpenAI Codex
tidy pi       # Pi Coding Agent
tidy cursor   # Cursor
```

Then just ask your agent:

> **"Scan `~/Downloads` with TidyPlace and show me an in-place organization plan."**

<br/>

## How It Works

```mermaid
flowchart LR
  A["Messy Folder<br/>(Allowlisted Only)"] --> B["Local Engine<br/>OCR · PDF · Dedup"]
  B --> C{"🛡️ Privacy Guard<br/>(100% Local)"}
  C -- "Secrets / Keys" --> D["Blocked Locally<br/>0 Bytes to LLM"]
  C -- "Safe Metadata / Redacted Text" --> E["Active Agent LLM<br/>(AGY / Pi / Codex / Claude)"]
  E --> F["🍱 Bento Preview UI<br/>🔐 Execution Lock"]
  F -- "Human Clicks Apply" --> G["In-Place Tidy<br/>+ 100% 1-Click Undo"]
```

<br/>

## CLI

Security policy and folder authorization can **never** be modified by an LLM — only by you in the UI or terminal:

```bash
tidy policy                      # View allowed folders, privacy mode & execution lock
tidy allow ~/Documents/Inbox     # Authorize a folder (or: tidy allow --pick)
tidy strict                      # Switch privacy mode: strict (0 content) | standard
tidy lock on                     # Toggle anti-prompt-injection execution lock: on | off
tidy apply <planId>              # Approve & execute from terminal (headless agents)
tidy undo [runId]                # 100% rollback (restores moved & trashed files)
```

<br/>

## Platform Support

| OS | Offline OCR / PDF / Thumbnails | Trash & Folder Picker | Status |
| --- | --- | --- | --- |
| **macOS** | Apple Vision + PDFKit + ImageIO | Native Trash + Finder | Deeply tested on device |
| **Windows** | `Windows.Media.Ocr` + `unpdf` + `System.Drawing` | `_待清理/` + WinForms | Verified in CI |
| **Linux** | `tesseract` (optional) + `unpdf` | `_待清理/` + `zenity`/`kdialog` | Verified in CI |

<details>
<summary><strong>Build from source & run red-team E2E tests</strong></summary>

```bash
git clone https://github.com/111hell/tidyplace.git && cd tidyplace
pnpm install && pnpm run build && npm link
pnpm run test:e2e
```

</details>

<br/>

<div align="center">
  <sub>MIT License · Built for clean desks and calm minds.</sub>
</div>
