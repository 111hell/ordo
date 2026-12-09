# TidyPlace

[English](./README.md) | 简体中文

一款**本地优先、零额外 API 费用、带本地隐私守卫与 100% 一键撤回**的跨平台 AI 文件整理插件，支持 **Antigravity (AGY)**、**Pi**、**Codex**、**Claude Code**、**Cursor** 及任意兼容 MCP 的 Agent。

专治 `~/Downloads` 和 `~/Desktop` 里堆满的未命名截屏、PDF、重复副本、过期安装包，以及不小心混在其中的密钥与账单。

---

## 核心特性

- **原地整理 + 规范重命名**：只在目标文件夹内部聚成少量清晰子目录，绝不跨目录乱搬；结合离线 OCR 与 PDF 正文提取，把 `截屏 2026-xxx.png`、`IMG_7082.PNG`、`未命名.pdf` 重命名为可读的 `YYYY-MM-DD_<主题>.<扩展名>`。
- **超大目录分批扫描**：支持 `offset`、`maxFiles`、`sortBy` 分页扫描（默认每批 100 项，返回 `hasMore` / `nextOffset` / `remainingFiles`），几百个文件的目录也能顺滑分批处理，面板顶部提供一键 **「扫下一批」**。
- **零配置借用现有大模型**：直接复用你当前对话里的 Agent 模型能力，无需额外申请或填写任何第三方 API Key。
- **3 秒拍板的 Bento 鸟瞰可视化面板（AGY MCP App）**：
  - **一屏总览**：顶部展示整理前后对比与释放空间占比条；主区以 Bento 目录卡片网格呈现，每张卡片带 4 格缩略图拼贴与**整组开关**，告别几百行长滚动。
  - **按需钻取**：点击任意目录卡片可切入明细，支持**紧凑单行列表**与**缩略图墙**（截图类目录自动默认进入图墙）、行内微调、一键改整组目录名，以及 **100% 一键撤回**。
- **纵深安全与隐私防线**：
  - **目录白名单授权**：默认仅放行 `~/Downloads` 与 `~/Desktop`，其他目录必须由人通过系统文件夹弹窗或终端 CLI（`tidyplace allow <目录>`）显式授权；系统根目录、用户主目录、隐藏目录、`~/.ssh`、`~/.aws`、`AppData` 及代码工程目录（`.git`、`package.json`、`go.mod` 等）代码层硬保护。
  - **本地敏感凭据拦截与隐私脱敏**：自动检测云服务密钥（AWS / 腾讯云）、PEM 私钥、恢复码、明文密码、数据库连接串、JWT、`.env` / `.key` 等高危文件（**包括截图 OCR 扫出的密钥**），**正文在本地直接拦截，0 字符上传大模型**，且强制禁止自动移入废纸篓；身份证号、银行卡号在本地自动脱敏。
  - **严格零正文模式（Strict）**：一键开启后，所有文件正文与 OCR 文字一律不出本机，仅传文件名与基础元数据。
  - **防提示词注入安全执行锁（默认开启）**：大模型仅可扫描与提案，不能静默移动或清理文件——物理执行必须由你在 AGY 面板点击按钮，或在终端亲自运行 `tidyplace apply <planId>`。
  - **符号链接与半成品防护**：全链路 `lstat` + `realpath` 拒绝符号链接逃逸，跳过下载半成品（`.crdownload` / `.part` / `.icloud`），绝不执行永久删除（仅移入系统废纸篓或 `_待清理/`），并记录完整事务日志支持原路还原与历史找回。

---

## 系统支持矩阵

> **实测说明**：已在真实 **macOS** 环境完成深度实测（含 Apple Silicon 离线 Vision OCR、PDFKit、访达目录选择器与 AGY 实时面板）；**Windows** 与 **Linux** 适配层已完成并通过三端 CI 测试，非常欢迎 Win/Linux 用户试用并提 Issue 反馈！

| 能力 | macOS | Windows 10/11 | Linux |
| --- | --- | --- | --- |
| 核心扫描、白名单、隐私守卫、执行锁、一键撤回、MCP 与面板 | 完整支持（真机深度实测） | 完整支持（CI 验证） | 完整支持（CI 验证） |
| 图片离线 OCR | Apple Vision（原生 Swift） | `Windows.Media.Ocr`（PowerShell） | 本机 `tesseract` CLI（若已安装） |
| PDF 正文提取 | Apple PDFKit + 扫描版 OCR | 纯 JS（`unpdf`） | 纯 JS（`unpdf`） |
| 缩略图预览 | ImageIO + PDFKit | `System.Drawing` + 内联兜底 | 小图直接内联（`<= 256 KB`） |
| 安全清理（100% 可撤回） | macOS 废纸篓（`FileManager`） | `<目标目录>/_待清理/` | `<目标目录>/_待清理/` |
| 原生选目录弹窗与文件定位 | 访达（`osascript` / `open -R`） | `FolderBrowserDialog` / `explorer /select` | `zenity` 或 `kdialog` / `xdg-open` |

---

## 快速开始

### 方式一：通过 npm / npx 一键接入（发包后推荐）

```bash
# Antigravity (AGY) —— 自动安装 Bento 可视化插件与技能（无需重启）
npx -y tidyplace setup agy

# Pi / Codex / Claude Code / Cursor —— 输出即贴即用的 MCP 配置与技能路径
npx -y tidyplace setup pi
npx -y tidyplace setup codex
npx -y tidyplace setup claude
npx -y tidyplace setup cursor
```

### 方式二：从 GitHub 源码构建安装

前置依赖：Node.js `>= 20` 与 `pnpm`（macOS 如需原生 Apple Vision OCR，需已装 Xcode Command Line Tools）。

```bash
git clone https://github.com/111hell/tidyplace.git
cd tidyplace
pnpm install
pnpm run build

# 选择你使用的 Agent 平台一键接入：
node dist/cli.mjs setup agy     # 自动安装到 ~/.gemini/config/plugins/tidyplace
node dist/cli.mjs setup pi      # 打印 Pi 接入配置
node dist/cli.mjs setup codex   # 打印 Codex TOML 配置片段
node dist/cli.mjs setup claude  # 打印 Claude Code 添加命令
node dist/cli.mjs setup cursor  # 打印 Cursor mcp.json 配置片段
```

*（可选：在仓库根目录运行 `npm link`，之后即可在任意目录直接输入 `tidyplace` 命令。）*

---

## 跨平台终端 CLI（仅人类可改策略与确认执行）

任何大模型工具都无法修改白名单或隐私模式。除了在 AGY 面板的 **「目录与安全」** 页签可视化操作外，所有平台用户均可在终端直接管理：

```bash
# 查看已授权目录白名单、隐私模式与执行锁状态
tidyplace policy

# 授权新目录（手动指定路径，或呼出系统原生窗口选择）
tidyplace allow ~/Documents/临时资料
tidyplace allow --pick

# 撤销某目录授权
tidyplace disallow ~/Documents/临时资料

# 切换隐私模式（standard | strict）或安全执行锁（on | off）
tidyplace config --privacy strict
tidyplace config --execution-lock on

# 人工确认并执行整理方案（适用于 Pi / Codex / Claude Code 等无 UI 场景）
tidyplace apply <planId>

# 100% 原路撤回最近一次（或指定 runId）整理
tidyplace undo [runId]

# 清空本地扫描缓存与历史找回索引
tidyplace clear-cache
```

*（若未执行 `npm link` / 全局安装，将命令中的 `tidyplace` 替换为 `node dist/cli.mjs` 即可。）*

---

## 本地开发与验证

```bash
# 全量构建：macOS 原生助手 + 核心引擎 + 单文件 UI + MCP 服务 + 独立分发包 dist/
pnpm run build

# 运行 13 项跨平台红队安全、分页、CLI 与撤回端到端测试
pnpm run test:e2e

# 本地预览 npm 发包清单与体积
npm pack --dry-run
```

## 开源协议

MIT
