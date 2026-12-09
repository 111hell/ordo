#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve symlinks (e.g. ~/.gemini/config/plugins/ordo -> repo/plugin) across macOS, Windows, and Linux
const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(path.dirname(selfPath), '../..');

process.env.ORDO_HELPER_BIN = path.join(repoRoot, 'native', 'bin', 'ordo-mac-helper');
process.env.ORDO_WIN_HELPER = path.join(repoRoot, 'native', 'win-helper.ps1');
process.env.ORDO_UI_HTML = path.join(repoRoot, 'packages', 'ui', 'dist', 'index.html');

const cliEntry = path.join(repoRoot, 'packages', 'mcp-server', 'dist', 'cli.js');
await import(pathToFileURL(cliEntry).href);
