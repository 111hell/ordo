# TidyPlace

English | [简体中文](./README.zh-CN.md)

Local-first, privacy-guarded AI file organizer for **Antigravity (AGY)**, **Pi**, **Codex**, **Claude Code**, **Cursor**, and any MCP-compatible agent.

Zero extra API keys required — TidyPlace runs local scanning, offline OCR/PDF extraction, duplicate detection, and secret redaction on your machine, lets your active AI agent propose clean in-place folder structures and descriptive filenames, and gives you a glanceable visual confirmation UI with **100% transactional undo**.

---

## Key Features

- **In-Place Organization & Smart Renaming**: Organizes messy folders (`~/Downloads`, `~/Desktop`, or any authorized folder) into a few clean subfolders without scattering files across your drive, turning noisy names (`Screenshot...`, `IMG_...`, `未命名.pdf`) into readable `YYYY-MM-DD_<topic>.<ext>` names.
- **Batched Scanning for Huge Folders**: Clean pagination (`offset`, `maxFiles`, `sortBy`, `nextOffset`, `remainingFiles`) handles 300+ file directories smoothly in bite-sized batches with a one-click **"Scan next batch"** button.
- **Zero-Config LLM Brain**: Uses whichever AI agent you are already talking to — no separate OpenAI/Gemini API key setup.
- **Glanceable Bento Preview UI (AGY MCP App)**:
  - **Level 1 (One-screen overview)**: Before/After summary bar + Bento folder cards with 4-slot thumbnail collages, per-folder toggle switches, and quick jump chips for trash & sensitive files.
  - **Level 2 (Drill-down)**: Compact single-line list or Thumbnail Gallery Wall (auto-selected for screenshot folders), inline rename, group folder rename, and 1-click **Undo**.
- **Built-In Security & Privacy Guardrails**:
  - **Directory Allowlist**: Only `~/Downloads` and `~/Desktop` are authorized by default. Additional folders require explicit human authorization via native OS folder picker or CLI (`tidyplace allow <dir>`). System roots, home root, hidden directories, `~/.ssh`, `~/.aws`, `AppData`, and code repositories (`.git`, `package.json`, `go.mod`, etc.) are hard-protected.
  - **Local Secret Interception & PII Redaction**: High-risk credentials (AWS/Tencent keys, PEM private keys, recovery codes, passwords, DB connection strings, JWTs, `.env`, `.key`) are blocked locally — **0 characters sent to the LLM** and automatically prevented from accidental trashing. Personal ID / bank card numbers are masked locally.
  - **Strict Zero-Content Mode**: Optional toggle where zero file text or OCR ever leaves your machine (metadata-only classification).
  - **Anti-Prompt-Injection Execution Lock (ON by default)**: LLMs can scan and propose, but cannot silently move or trash files. Physical execution requires clicking **Apply** in the UI or running `tidyplace apply <planId>` in your terminal.
  - **Symlink & In-Progress Defense**: Rejects symlinks (`lstat` + `realpath`), skips partial downloads (`.crdownload`, `.part`, `.icloud`), never runs `rm` (moves to macOS Trash or `_待清理/`), and records a full rollback manifest.

---

## OS Support Matrix

> **Verification status**: Deeply tested on real **macOS** workflows (including Apple Silicon Vision OCR, PDFKit, Finder picker, and AGY live UI). **Windows** and **Linux** adapters are implemented and verified in CI — real-machine feedback and issues from Windows/Linux users are very welcome!

| Capability | macOS | Windows 10/11 | Linux |
| --- | --- | --- | --- |
| Core scan, allowlist, privacy guard, execution lock, undo, MCP & UI | Full (tested on device) | Full (CI) | Full (CI) |
| Offline image OCR | Apple Vision (native Swift) | `Windows.Media.Ocr` (PowerShell) | `tesseract` CLI (if installed) |
| PDF text extraction | Apple PDFKit + scanned PDF OCR | Pure JS (`unpdf`) | Pure JS (`unpdf`) |
| Thumbnails | ImageIO + PDFKit | `System.Drawing` + inline fallback | Direct inline fallback (`<= 256 KB`) |
| Safe trash (100% undoable) | macOS Trash (`FileManager`) | `<targetDir>/_待清理/` | `<targetDir>/_待清理/` |
| Native folder picker & reveal | Finder (`osascript` / `open -R`) | `FolderBrowserDialog` / `explorer /select` | `zenity` or `kdialog` / `xdg-open` |

---

## Quick Start

### Option A: One-Line Install via npm / npx (Recommended once published)

```bash
# Antigravity (AGY) — installs Bento UI plugin + skill automatically
npx -y tidyplace setup agy

# Pi / Codex / Claude Code / Cursor — prints ready-to-paste MCP config + skill path
npx -y tidyplace setup pi
npx -y tidyplace setup codex
npx -y tidyplace setup claude
npx -y tidyplace setup cursor
```

### Option B: Install from GitHub Source

```bash
git clone https://github.com/111hell/tidyplace.git
cd tidyplace
pnpm install
pnpm run build

# One-step setup for your preferred agent:
node dist/cli.mjs setup agy     # installs AGY plugin into ~/.gemini/config/plugins/tidyplace
node dist/cli.mjs setup pi      # prints Pi config
node dist/cli.mjs setup codex   # prints Codex TOML snippet
node dist/cli.mjs setup claude  # prints Claude Code command
node dist/cli.mjs setup cursor  # prints Cursor mcp.json snippet
```

*(For AGY plugin contributors developing locally, you can also symlink `ln -sfn "$(pwd)/plugin" ~/.gemini/config/plugins/tidyplace` so edits hot-reload cleanly.)*

---

## Cross-Platform CLI (Human-Only Policy & Approval)

No LLM tool can alter your allowlist or privacy policy. Manage them anytime from the AGY UI **Directory & Security** tab, or via CLI from any terminal:

```bash
# Inspect authorized directories, privacy mode, and execution lock
tidyplace policy

# Authorize a new folder (path or native OS folder picker)
tidyplace allow ~/Documents/Inbox
tidyplace allow --pick

# Revoke folder authorization
tidyplace disallow ~/Documents/Inbox

# Switch privacy mode (standard | strict) or execution lock (on | off)
tidyplace config --privacy strict
tidyplace config --execution-lock on

# Approve and apply a plan from terminal (for headless agents like Pi/Codex/Claude Code)
tidyplace apply <planId>

# 100% rollback latest (or specific) run
tidyplace undo [runId]

# Clear local scan caches and search history index
tidyplace clear-cache
```

*(If running from a local clone without global install, replace `tidyplace` with `node dist/cli.mjs`.)*

---

## Development & Verification

```bash
# Build native helper (macOS), core engine, single-file UI, MCP server, and standalone dist/ bundle
pnpm run build

# Run full security red-team + cross-platform CLI + pagination + MCP/OCR/Undo E2E suite
pnpm run test:e2e

# Verify npm publishable tarball contents locally
npm pack --dry-run
```

## License

MIT
