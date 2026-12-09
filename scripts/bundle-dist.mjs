#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'dist');

await fs.mkdir(outDir, { recursive: true });

// 1. Bundle @tidyplace/core + @tidyplace/mcp-server into a single standalone ESM CLI (zero workspace:* deps!)
await build({
  entryPoints: [path.join(repoRoot, 'packages/mcp-server/src/cli.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(outDir, 'cli.mjs'),
  external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*', 'unpdf', 'zod'],
  banner: {
    js: '/* TidyPlace bundled CLI & MCP server */',
  },
  logLevel: 'info',
});

// Ensure executable bit on Unix
if (process.platform !== 'win32') {
  await fs.chmod(path.join(outDir, 'cli.mjs'), 0o755);
}

// 2. Copy single-file MCP App UI HTML alongside dist/cli.mjs
await fs.copyFile(path.join(repoRoot, 'packages/ui/dist/index.html'), path.join(outDir, 'ui.html'));

console.log('[tidyplace] Bundled standalone package into dist/cli.mjs + dist/ui.html');
