#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve symlinks (e.g. ~/.gemini/config/plugins/tidyplace -> repo/plugin) across macOS, Windows, and Linux
const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(path.dirname(selfPath), '../..');

process.env.TIDYPLACE_HELPER_BIN = path.join(repoRoot, 'native', 'bin', 'tidyplace-mac-helper');
process.env.TIDYPLACE_WIN_HELPER = path.join(repoRoot, 'native', 'win-helper.ps1');
process.env.TIDYPLACE_UI_HTML = path.join(repoRoot, 'packages', 'ui', 'dist', 'index.html');

const cliEntry = path.join(repoRoot, 'packages', 'mcp-server', 'dist', 'cli.js');
await import(pathToFileURL(cliEntry).href);
