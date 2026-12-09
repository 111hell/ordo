# TidyPlace

[English](./README.md) | 简体中文

[![CI](https://github.com/111hell/tidyplace/actions/workflows/ci.yml/badge.svg)](https://github.com/111hell/tidyplace/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tidyplace)](https://www.npmjs.com/package/tidyplace)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**本地优先、防泄密、可 100% 撤回的 AI 文件整理插件**，兼容 AGY、Pi、Codex、Claude Code 与 Cursor。  
无需额外 API Key，离线 OCR 看懂截屏与 PDF，原地归类重命名，并带一屏 Bento 缩略图确认面板。

## 快速开始

全局安装一次即可直接敲 `tidy`（也可免安装跑 `npx -y tidyplace <平台>`）：

```bash
npm i -g tidyplace

tidy agy      # Antigravity（含 Bento 可视化面板与技能）
tidy claude   # Claude Code
tidy codex    # OpenAI Codex
tidy pi       # Pi Coding Agent
tidy cursor   # Cursor
```

接入后直接对你的 Agent 说：

> 「用 TidyPlace 扫描 `~/Downloads`，先给我原地整理方案。」

## 核心亮点

- **零额外费用**：离线 OCR、PDF 正文提取和 SHA256 去重全部本机完成，直接复用你当前 Agent 的模型。
- **3 秒拍板，拒绝长滚动**：AGY 端提供一屏 Bento 目录卡片（4 格缩略图拼贴 + 整组开关 + 截图图墙），支持超大目录分批续扫。
- **本地隐私与凭据守卫**：云密钥、私钥、密码、数据库连接串、恢复码（**含截屏 OCR 扫出的密钥**）本地直接拦截，**0 字符上传模型**；身份证/银行卡自动脱敏；支持一键切换**严格零正文模式**。
- **默认防失控**：仅放行白名单目录（默认 `~/Downloads`、`~/Desktop`），硬保护系统/隐藏/代码仓库目录与符号链接；默认开启**防提示词注入执行锁**（AI 只提案，必须由人点击或终端确认）；绝不真删，随时 **100% 一键原路撤回**。

## 常用 CLI（策略仅人类可改）

```bash
tidy policy                      # 查看授权目录与安全策略
tidy allow ~/Documents/杂物      # 授权目录（支持 tidy allow --pick 系统弹窗）
tidy strict                      # 秒切隐私模式：strict（零正文）| standard（脱敏）
tidy lock on                     # 开关安全执行锁：on | off
tidy apply <planId>              # 终端确认执行
tidy undo [runId]                # 100% 一键原路撤回
```

## 系统支持

| 系统 | OCR / PDF / 缩略图 | 安全清理与目录选择 | 验证状态 |
| --- | --- | --- | --- |
| **macOS** | Apple Vision + PDFKit + ImageIO | 系统废纸篓 + 访达弹窗 | 真机深度实测 |
| **Windows** | `Windows.Media.Ocr` + `unpdf` + `System.Drawing` | `_待清理/` + 原生弹窗 | CI 通过（欢迎反馈） |
| **Linux** | `tesseract`（可选）+ `unpdf` | `_待清理/` + `zenity`/`kdialog` | CI 通过（欢迎反馈） |

## 源码构建

```bash
git clone https://github.com/111hell/tidyplace.git && cd tidyplace
pnpm install && pnpm run build && npm link
pnpm run test:e2e
```

## License

MIT
