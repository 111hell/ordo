# TidyPlace

English | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/111hell/tidyplace/actions/workflows/ci.yml/badge.svg)](https://github.com/111hell/tidyplace/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tidyplace)](https://www.npmjs.com/package/tidyplace)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Local-first, privacy-guarded AI file organizer** for AGY, Pi, Codex, Claude Code, and Cursor.  
Organizes messy folders in place with offline OCR, Bento thumbnail preview, secret interception, and **100% undo** — no extra API keys needed.

## Quick Start

Install once to use `tidy` anywhere (or run directly with `npx -y tidyplace <agent>`):

```bash
npm i -g tidyplace

tidy agy      # Antigravity (full Bento visual UI + skill)
tidy claude   # Claude Code
tidy codex    # OpenAI Codex
tidy pi       # Pi Coding Agent
tidy cursor   # Cursor
```

Then tell your agent:

> "Scan `~/Downloads` with TidyPlace and show me an in-place organization plan."

## Why TidyPlace

- **Zero extra API keys** — runs local OCR, PDF extraction, and SHA256 dedup on your machine, then uses your active agent's LLM.
- **3-second review, not another Finder** — Bento folder overview with 4-slot thumbnail collages, per-folder toggles, gallery wall, and batched scanning (`offset` / `nextOffset`) for 300+ file folders.
- **Privacy & secret guard** — blocks cloud keys, private keys, passwords, DB URLs, and recovery codes locally (**0 bytes sent to the LLM**, even from screenshot OCR); masks personal IDs; includes a **Strict metadata-only** mode.
- **Safe by default** — allowlist-only (`~/Downloads`, `~/Desktop` by default), symlink/project-dir protection, anti-prompt-injection **Execution Lock** (AI can only propose; human confirms), never `rm`, **100% transactional undo**.

## CLI (Human-Only Policy & Approval)

```bash
tidy policy                      # Show allowed dirs & security policy
tidy allow ~/Documents/Inbox     # Authorize a folder (or: tidy allow --pick)
tidy strict                      # Switch privacy mode: strict | standard
tidy lock on                     # Execution lock: on | off
tidy apply <planId>              # Approve & apply a plan
tidy undo [runId]                # 100% rollback
```

## Platform Support

| OS | OCR / PDF / Thumbnails | Trash & Picker | Status |
| --- | --- | --- | --- |
| **macOS** | Apple Vision + PDFKit + ImageIO | Native Trash + Finder | Tested on device |
| **Windows** | `Windows.Media.Ocr` + `unpdf` + `System.Drawing` | `_待清理/` + WinForms | CI verified |
| **Linux** | `tesseract` (optional) + `unpdf` | `_待清理/` + `zenity`/`kdialog` | CI verified |

## Build from Source

```bash
git clone https://github.com/111hell/tidyplace.git && cd tidyplace
pnpm install && pnpm run build && npm link
pnpm run test:e2e
```

## License

MIT
