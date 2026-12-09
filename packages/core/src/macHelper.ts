import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { extractText, getDocumentProxy } from 'unpdf';
import type { ThumbnailResult } from './types.js';

const execFileAsync = promisify(execFile);

export interface NativeExtractInput {
  path: string;
  kind: 'image' | 'pdf';
}

export interface NativeExtractOutput {
  path: string;
  text: string;
  width?: number;
  height?: number;
  pageCount?: number;
  ocrUsed: boolean;
  error?: string;
}

export interface NativeTrashResult {
  original: string;
  trashedPath?: string;
  error?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let lazyBuildPromise: Promise<string | null> | null = null;

function resolveMacSwiftSource(): string | null {
  const candidates = [
    path.resolve(__dirname, '../native/mac-helper.swift'),
    path.resolve(__dirname, '../../../native/mac-helper.swift'),
    path.resolve(__dirname, '../../native/mac-helper.swift'),
    path.resolve(process.cwd(), 'native/mac-helper.swift'),
  ];
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.R_OK);
      return c;
    } catch {
      // try next
    }
  }
  return null;
}

async function computeSourceHash(srcFile: string): Promise<string | null> {
  try {
    const content = await fs.promises.readFile(srcFile);
    return crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

export async function ensureMacHelperBuilt(): Promise<string | null> {
  if (process.platform !== 'darwin') return null;

  const srcFile = resolveMacSwiftSource();
  const srcHash = srcFile ? await computeSourceHash(srcFile) : null;
  const cacheDir = path.join(os.homedir(), '.tidyplace', 'bin');
  const cachedBin = path.join(cacheDir, srcHash ? `tidyplace-mac-helper-${srcHash}` : 'tidyplace-mac-helper');

  // Prefer explicit/repo prebuilt binaries (when up-to-date) or content-hashed cache
  const prebuiltCandidates = [
    process.env.TIDYPLACE_HELPER_BIN,
    path.resolve(__dirname, '../native/bin/tidyplace-mac-helper'),
    path.resolve(__dirname, '../../../native/bin/tidyplace-mac-helper'),
    path.resolve(__dirname, '../../native/bin/tidyplace-mac-helper'),
    path.resolve(process.cwd(), 'native/bin/tidyplace-mac-helper'),
  ].filter((p): p is string => Boolean(p));

  try {
    await fs.promises.access(cachedBin, fs.constants.X_OK);
    return cachedBin;
  } catch {
    // not cached for this source hash yet
  }

  let srcMtime = 0;
  if (srcFile) {
    try {
      srcMtime = (await fs.promises.stat(srcFile)).mtimeMs;
    } catch {
      srcMtime = 0;
    }
  }
  for (const candidate of prebuiltCandidates) {
    try {
      await fs.promises.access(candidate, fs.constants.X_OK);
      const binMtime = (await fs.promises.stat(candidate)).mtimeMs;
      if (srcMtime === 0 || binMtime >= srcMtime) {
        return candidate;
      }
    } catch {
      // try next
    }
  }

  if (!srcFile) return null;
  if (lazyBuildPromise) return lazyBuildPromise;

  // Non-blocking lazy compilation into ~/.tidyplace/bin/tidyplace-mac-helper-<sha256>
  lazyBuildPromise = (async () => {
    try {
      await fs.promises.mkdir(cacheDir, { recursive: true, mode: 0o700 });
      const tmpBin = path.join(cacheDir, `tidyplace-mac-helper.${crypto.randomBytes(3).toString('hex')}.tmp`);
      await execFileAsync(
        'swiftc',
        [
          '-O',
          srcFile,
          '-o',
          tmpBin,
          '-framework',
          'Vision',
          '-framework',
          'PDFKit',
          '-framework',
          'AppKit',
          '-framework',
          'ImageIO',
        ],
        { timeout: 30000 },
      );
      await fs.promises.chmod(tmpBin, 0o755);
      await fs.promises.rename(tmpBin, cachedBin);
      return cachedBin;
    } catch {
      return null;
    }
  })();

  return lazyBuildPromise;
}

export async function resolveMacHelperPath(): Promise<string | null> {
  return ensureMacHelperBuilt();
}

function resolveWinHelperPath(): string | null {
  if (process.platform !== 'win32') return null;
  const candidates = [
    process.env.TIDYPLACE_WIN_HELPER,
    path.resolve(__dirname, '../native/win-helper.ps1'),
    path.resolve(__dirname, '../../../native/win-helper.ps1'),
    path.resolve(__dirname, '../../native/win-helper.ps1'),
    path.resolve(process.cwd(), 'native/win-helper.ps1'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.R_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  return null;
}

function runHelperWithStdin(
  helperPath: string,
  subcommand: string,
  stdinJson: unknown,
  timeoutMs = 45000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(helperPath, [subcommand], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`tidyplace-mac-helper ${subcommand} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(`tidyplace-mac-helper ${subcommand} exited ${code}: ${stderr.trim()}`));
      }
    });

    child.stdin.write(JSON.stringify(stdinJson));
    child.stdin.end();
  });
}

/** Pure-JS cross-platform PDF text extractor (Windows / Linux / macOS fallback) */
export async function extractPdfTextJs(filePath: string): Promise<NativeExtractOutput> {
  try {
    const buf = await fs.promises.readFile(filePath);
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { totalPages, text } = await extractText(pdf, { mergePages: true });
    const raw = typeof text === 'string' ? text.trim() : '';
    const trimmed = raw.length > 1200 ? raw.slice(0, 1200) : raw;
    return {
      path: filePath,
      text: trimmed,
      pageCount: totalPages,
      ocrUsed: false,
    };
  } catch (err) {
    return {
      path: filePath,
      text: '',
      ocrUsed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function extractImageWin(filePath: string): Promise<NativeExtractOutput> {
  const script = resolveWinHelperPath();
  if (!script) {
    return { path: filePath, text: '', ocrUsed: false };
  }
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, 'ocr', filePath],
      { timeout: 25000, maxBuffer: 2 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout.trim()) as {
      text?: string;
      width?: number;
      height?: number;
      ocrUsed?: boolean;
      error?: string;
    };
    return {
      path: filePath,
      text: parsed.text ?? '',
      width: parsed.width,
      height: parsed.height,
      ocrUsed: Boolean(parsed.ocrUsed),
      error: parsed.error,
    };
  } catch {
    return { path: filePath, text: '', ocrUsed: false };
  }
}

async function extractImageLinuxTesseract(filePath: string): Promise<NativeExtractOutput> {
  try {
    // Try Chinese + English first; fall back to English if chi_sim isn't installed
    let stdout = '';
    try {
      const res = await execFileAsync('tesseract', [filePath, 'stdout', '-l', 'chi_sim+eng'], {
        timeout: 20000,
        maxBuffer: 2 * 1024 * 1024,
      });
      stdout = res.stdout;
    } catch {
      const res = await execFileAsync('tesseract', [filePath, 'stdout'], {
        timeout: 20000,
        maxBuffer: 2 * 1024 * 1024,
      });
      stdout = res.stdout;
    }
    const trimmed = stdout.trim();
    return {
      path: filePath,
      text: trimmed.length > 1200 ? trimmed.slice(0, 1200) : trimmed,
      ocrUsed: true,
    };
  } catch {
    return { path: filePath, text: '', ocrUsed: false };
  }
}

export async function extractMediaBatch(items: NativeExtractInput[]): Promise<Map<string, NativeExtractOutput>> {
  const map = new Map<string, NativeExtractOutput>();
  if (items.length === 0) return map;

  // 1. macOS fast path: compiled native Apple Vision + PDFKit helper
  const macHelper = await resolveMacHelperPath();
  if (macHelper) {
    const chunkSize = 16;
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      try {
        const stdout = await runHelperWithStdin(macHelper, 'extract', chunk, 60000);
        const parsed = JSON.parse(stdout) as NativeExtractOutput[];
        for (const entry of parsed) {
          map.set(entry.path, entry);
        }
      } catch {
        // graceful fallback per chunk
      }
    }
    return map;
  }

  // 2. Cross-platform fallback (Windows / Linux / macOS without Swift helper)
  for (const item of items) {
    if (item.kind === 'pdf') {
      map.set(item.path, await extractPdfTextJs(item.path));
    } else if (process.platform === 'win32') {
      map.set(item.path, await extractImageWin(item.path));
    } else if (process.platform === 'linux') {
      map.set(item.path, await extractImageLinuxTesseract(item.path));
    }
  }

  return map;
}

const thumbnailCache = new Map<string, { mtimeMs: number; result: ThumbnailResult }>();
const MAX_THUMB_CACHE = 200;

const DIRECT_INLINE_IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function cacheThumb(cacheKey: string, mtimeMs: number, result: ThumbnailResult): ThumbnailResult {
  if (thumbnailCache.size >= MAX_THUMB_CACHE) {
    const firstKey = thumbnailCache.keys().next().value;
    if (firstKey) thumbnailCache.delete(firstKey);
  }
  thumbnailCache.set(cacheKey, { mtimeMs, result });
  return result;
}

export async function generateThumbnail(filePath: string, maxSize = 240): Promise<ThumbnailResult | null> {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return null;
  }
  const mtimeMs = stat.mtimeMs;
  const cacheKey = `${filePath}::${maxSize}`;
  const cached = thumbnailCache.get(cacheKey);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.result;
  }

  // 1. macOS native ImageIO + PDFKit thumbnail
  const macHelper = await resolveMacHelperPath();
  if (macHelper) {
    try {
      const { stdout } = await execFileAsync(macHelper, ['thumbnail', filePath, String(maxSize)], {
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout) as {
        mimeType?: string;
        dataUrl?: string;
        width?: number;
        height?: number;
      };
      if (parsed.dataUrl && parsed.mimeType) {
        return cacheThumb(cacheKey, mtimeMs, {
          mimeType: parsed.mimeType,
          dataUrl: parsed.dataUrl,
          width: parsed.width,
          height: parsed.height,
        });
      }
    } catch {
      return null;
    }
  }

  // 2. Windows System.Drawing thumbnail (for non-PDF images)
  const ext = path.extname(filePath).toLowerCase();
  if (process.platform === 'win32' && ext !== '.pdf') {
    const winScript = resolveWinHelperPath();
    if (winScript) {
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', winScript, 'thumbnail', filePath, String(maxSize)],
          { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
        );
        const parsed = JSON.parse(stdout.trim()) as {
          mimeType?: string;
          dataUrl?: string;
          width?: number;
          height?: number;
        };
        if (parsed.dataUrl && parsed.mimeType) {
          return cacheThumb(cacheKey, mtimeMs, {
            mimeType: parsed.mimeType,
            dataUrl: parsed.dataUrl,
            width: parsed.width,
            height: parsed.height,
          });
        }
      } catch {
        // fall through to direct inline check
      }
    }
  }

  // 3. Cross-platform zero-dependency fallback for small web-native images (<= 256 KiB)
  const mime = DIRECT_INLINE_IMAGE_MIMES[ext];
  if (mime && stat.size > 0 && stat.size <= 256 * 1024) {
    try {
      const buf = await fs.promises.readFile(filePath);
      return cacheThumb(cacheKey, mtimeMs, {
        mimeType: mime,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      });
    } catch {
      return null;
    }
  }

  return null;
}

export async function moveToMacTrash(paths: string[]): Promise<NativeTrashResult[] | null> {
  if (paths.length === 0) return [];
  const helperPath = await resolveMacHelperPath();
  if (!helperPath) return null; // Win/Linux cleanly falls back to <targetDir>/_待清理/ for guaranteed 100% undo

  const results: NativeTrashResult[] = [];
  const chunkSize = 10;
  for (let i = 0; i < paths.length; i += chunkSize) {
    const chunk = paths.slice(i, i + chunkSize);
    try {
      const stdout = await runHelperWithStdin(helperPath, 'trash', chunk, 45000);
      const parsed = JSON.parse(stdout) as NativeTrashResult[];
      results.push(...parsed);
    } catch {
      // Partial chunk failure: return what succeeded so earlier trashed files still have undo records
      for (const p of chunk) {
        results.push({ original: p, error: 'macOS Trash helper failed or timed out' });
      }
    }
  }
  return results;
}

export async function revealInFinder(filePath: string): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      await execFileAsync('open', ['-R', filePath], { timeout: 5000 });
      return true;
    }
    if (process.platform === 'win32') {
      await execFileAsync('explorer.exe', [`/select,${path.resolve(filePath)}`], { timeout: 5000 });
      return true;
    }
    if (process.platform === 'linux') {
      await execFileAsync('xdg-open', [path.dirname(filePath)], { timeout: 5000 });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function pickFolderNative(): Promise<string | null> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "选择要授权给 TidyPlace 整理的文件夹")'],
        { timeout: 120000 },
      );
      const picked = stdout.trim().replace(/\/+$/, '');
      return picked || null;
    }
    if (process.platform === 'win32') {
      const script = resolveWinHelperPath();
      if (!script) return null;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, 'pick-folder'],
        { timeout: 120000 },
      );
      const picked = stdout.trim().replace(/[\\/]+$/, '');
      return picked || null;
    }
    if (process.platform === 'linux') {
      try {
        const { stdout } = await execFileAsync(
          'zenity',
          ['--file-selection', '--directory', '--title=选择要授权给 TidyPlace 整理的文件夹'],
          { timeout: 120000 },
        );
        const picked = stdout.trim().replace(/\/+$/, '');
        return picked || null;
      } catch {
        const { stdout } = await execFileAsync(
          'kdialog',
          ['--getexistingdirectory', process.env.HOME || '/'],
          { timeout: 120000 },
        );
        const picked = stdout.trim().replace(/\/+$/, '');
        return picked || null;
      }
    }
    return null;
  } catch {
    return null;
  }
}
