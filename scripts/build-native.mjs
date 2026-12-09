#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

if (process.platform !== 'darwin') {
  console.log(
    `[tidyplace] Platform "${process.platform}": skipping macOS Swift helper build (using cross-platform PDF/OCR/thumbnail adapters).`,
  );
  process.exit(0);
}

const outDir = path.join(repoRoot, 'native', 'bin');
const srcFile = path.join(repoRoot, 'native', 'mac-helper.swift');
const outFile = path.join(outDir, 'tidyplace-mac-helper');

try {
  execFileSync('swiftc', ['--version'], { stdio: 'ignore' });
} catch {
  console.warn(
    '[tidyplace] Warning: swiftc not found on macOS. Skipping native Apple Vision helper (will fall back to cross-platform JS PDF extraction).',
  );
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
execFileSync(
  'swiftc',
  [
    '-O',
    srcFile,
    '-o',
    outFile,
    '-framework',
    'Vision',
    '-framework',
    'PDFKit',
    '-framework',
    'AppKit',
    '-framework',
    'ImageIO',
  ],
  { stdio: 'inherit' },
);
console.log(`[tidyplace] Built macOS native helper: ${outFile}`);
