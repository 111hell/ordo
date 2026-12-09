import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FileKind, ProtectedDirInfo } from './types.js';

const FORBIDDEN_UNIX_ROOTS = new Set([
  '/',
  '/System',
  '/Applications',
  '/Library',
  '/Users',
  '/Volumes',
  '/home',
  '/root',
  '/bin',
  '/sbin',
  '/usr',
  '/etc',
  '/var',
  '/private',
  '/dev',
  '/opt',
  '/proc',
  '/sys',
  '/boot',
  '/lib',
  '/lib64',
]);

const FORBIDDEN_WIN_PREFIXES = [
  '\\windows',
  '\\program files',
  '\\program files (x86)',
  '\\programdata',
  '\\recovery',
  '\\$recycle.bin',
  '\\system volume information',
];

const FORBIDDEN_HOME_SUBPATHS = [
  'Library',
  'AppData',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.config',
  '.local',
  '.gemini',
  '.codex',
  '.pi',
  '.claude',
  '.cursor',
  '.Trash',
];

const PROJECT_MARKERS: Array<{ marker: string; reason: string }> = [
  { marker: '.git', reason: 'Git 仓库目录' },
  { marker: 'package.json', reason: 'Node.js 项目目录' },
  { marker: 'go.mod', reason: 'Go 项目目录' },
  { marker: 'Cargo.toml', reason: 'Rust 项目目录' },
  { marker: 'pyproject.toml', reason: 'Python 项目目录' },
  { marker: 'pom.xml', reason: 'Java Maven 项目目录' },
  { marker: 'build.gradle', reason: 'Gradle 项目目录' },
  { marker: 'Makefile', reason: '工程构建目录' },
  { marker: '.venv', reason: 'Python 虚拟环境目录' },
  { marker: 'node_modules', reason: '前端依赖目录' },
];

const PROTECTED_DIR_EXTENSIONS = [
  '.app',
  '.xcodeproj',
  '.xcworkspace',
  '.bundle',
  '.framework',
  '.photoslibrary',
  '.tvlibrary',
  '.musiclibrary',
];

const IN_PROGRESS_EXTENSIONS = new Set([
  '.crdownload',
  '.download',
  '.part',
  '.partial',
  '.icloud',
  '.tmp',
  '.aria2',
]);

export function getDefaultAllowedDirs(): string[] {
  const home = os.homedir();
  return [path.join(home, 'Downloads'), path.join(home, 'Desktop')];
}

export function expandUserPath(inputPath: string): string {
  if (!inputPath || !inputPath.trim()) {
    throw new Error('目标目录路径不能为空');
  }
  const trimmed = inputPath.trim();
  const expanded =
    trimmed === '~'
      ? os.homedir()
      : trimmed.startsWith('~/') || trimmed.startsWith('~\\')
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  return path.resolve(expanded);
}

export function hasHiddenPathSegment(absPath: string): boolean {
  const parts = absPath.split(/[\\/]/).filter(Boolean);
  return parts.some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..');
}

function normalizeCompare(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

export async function assertSafeTargetDirBase(inputPath: string): Promise<string> {
  const expanded = expandUserPath(inputPath);
  const home = path.resolve(os.homedir());

  // Resolve realpath to eliminate symlink traversal tricks
  let resolved: string;
  try {
    resolved = await fs.realpath(expanded);
  } catch {
    throw new Error(`目录不存在或无权访问: ${expanded}`);
  }

  let lstat;
  try {
    lstat = await fs.lstat(expanded);
  } catch {
    throw new Error(`目录不存在或无权访问: ${expanded}`);
  }
  if (lstat.isSymbolicLink()) {
    throw new Error(`出于安全限制，不允许直接整理符号链接目录: ${expanded}`);
  }
  if (!lstat.isDirectory()) {
    throw new Error(`指定路径不是文件夹: ${expanded}`);
  }

  // Block filesystem / drive roots on all platforms (/, C:\, D:\, etc.)
  if (path.parse(resolved).root === resolved || FORBIDDEN_UNIX_ROOTS.has(resolved)) {
    throw new Error(`出于安全限制，不允许整理系统根目录或盘符根目录: ${resolved}`);
  }
  if (normalizeCompare(resolved) === normalizeCompare(home)) {
    throw new Error(`不允许直接整理整个用户主目录 (${home})，请指定具体子目录如 ~/Downloads 或 ~/Desktop`);
  }
  if (hasHiddenPathSegment(resolved)) {
    throw new Error(`出于安全限制，不允许整理隐藏目录或配置目录: ${resolved}`);
  }

  const cmpResolved = normalizeCompare(resolved);
  for (const sub of FORBIDDEN_HOME_SUBPATHS) {
    const blocked = normalizeCompare(path.join(home, sub));
    if (cmpResolved === blocked || cmpResolved.startsWith(blocked + path.sep)) {
      throw new Error(`出于安全限制，禁止访问系统或敏感凭据目录: ${resolved}`);
    }
  }

  if (process.platform === 'win32') {
    const withoutDrive = cmpResolved.replace(/^[a-z]:/, '');
    for (const prefix of FORBIDDEN_WIN_PREFIXES) {
      if (withoutDrive === prefix || withoutDrive.startsWith(prefix + '\\')) {
        throw new Error(`出于安全限制，禁止整理 Windows 系统目录: ${resolved}`);
      }
    }
  } else {
    for (const sysPrefix of ['/System/', '/Library/', '/Applications/', '/private/etc', '/etc/', '/proc/', '/sys/', '/boot/', '/usr/', '/var/']) {
      if (resolved.startsWith(sysPrefix)) {
        throw new Error(`出于安全限制，禁止整理系统目录: ${resolved}`);
      }
    }
  }

  return resolved;
}

export async function isDirWithinAllowedRoots(resolvedDir: string, allowedDirs: string[]): Promise<boolean> {
  for (const rawAllowed of allowedDirs) {
    let realAllowed: string;
    try {
      realAllowed = await fs.realpath(expandUserPath(rawAllowed));
    } catch {
      continue;
    }
    if (resolvedDir === realAllowed || isPathInside(realAllowed, resolvedDir)) {
      return true;
    }
  }
  return false;
}

export async function validateTargetDir(
  inputPath: string,
  options?: { allowedDirs?: string[]; enforceAllowlist?: boolean },
): Promise<string> {
  const resolved = await assertSafeTargetDirBase(inputPath);
  if (options?.enforceAllowlist) {
    const allowed = options.allowedDirs ?? getDefaultAllowedDirs();
    const ok = await isDirWithinAllowedRoots(resolved, allowed);
    if (!ok) {
      throw new Error(
        `目录未在授权白名单内: ${resolved}。为防止越权访问，请先在 TidyPlace 面板的「目录与安全」中添加并授权该目录后再扫描。`,
      );
    }
  }
  return resolved;
}

export async function assertRealFileInsideDir(targetDir: string, candidatePath: string): Promise<string> {
  const realDir = await fs.realpath(targetDir);
  let lstat;
  try {
    lstat = await fs.lstat(candidatePath);
  } catch {
    throw new Error(`文件不存在或无权访问: ${candidatePath}`);
  }
  if (lstat.isSymbolicLink()) {
    throw new Error(`安全拦截：拒绝操作符号链接文件 (${path.basename(candidatePath)})`);
  }
  if (!lstat.isFile()) {
    throw new Error(`目标不是普通文件: ${candidatePath}`);
  }
  const realFile = await fs.realpath(candidatePath);
  if (!isPathInside(realDir, realFile)) {
    throw new Error(`安全拦截：文件真实路径越界 (${candidatePath})`);
  }
  return realFile;
}

export async function assertSafeSourceRelPath(targetDir: string, sourceRelPath: string): Promise<string> {
  const cleanRel = sourceRelPath.trim().replace(/^\.\/+/, '');
  if (
    !cleanRel ||
    cleanRel.includes('/') ||
    cleanRel.includes('\\') ||
    cleanRel === '.' ||
    cleanRel === '..' ||
    cleanRel.startsWith('.')
  ) {
    throw new Error(`安全拦截：只允许整理目标目录顶层的非隐藏文件 (${sourceRelPath})`);
  }
  if (isInProgressOrPlaceholderFile(cleanRel)) {
    throw new Error(`安全拦截：拒绝操作下载中或占位文件 (${cleanRel})`);
  }
  const sourceAbsPath = path.resolve(targetDir, cleanRel);
  if (!isPathInside(targetDir, sourceAbsPath)) {
    throw new Error(`源文件路径越界（必须在目标目录内）: ${sourceRelPath}`);
  }
  return assertRealFileInsideDir(targetDir, sourceAbsPath);
}

export async function assertSafeSubdirInDir(targetDir: string, cleanSubdir: string): Promise<string> {
  const realDir = await fs.realpath(targetDir);
  if (!cleanSubdir) return realDir;

  const parts = cleanSubdir.split('/').filter(Boolean);
  let cur = realDir;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`安全拦截：目标子目录不能为符号链接 (${cleanSubdir})`);
      }
      if (!st.isDirectory()) {
        throw new Error(`目标子目录与已有普通文件重名 (${part})`);
      }
      if (i === 0) {
        const protectedInfo = await detectProtectedDirectory(cur, part);
        if (protectedInfo) {
          throw new Error(`安全拦截：禁止向受保护目录 (${protectedInfo.name}: ${protectedInfo.reason}) 写入文件`);
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        break;
      }
      throw err;
    }
  }
  const finalPath = path.join(realDir, cleanSubdir);
  if (!isPathInside(realDir, finalPath)) {
    throw new Error(`目标子目录越界: ${cleanSubdir}`);
  }
  return finalPath;
}

export function isInProgressOrPlaceholderFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  const ext = path.extname(lower);
  if (IN_PROGRESS_EXTENSIONS.has(ext)) return true;
  if (lower.endsWith('.icloud') || lower.startsWith('~$')) return true;
  return false;
}

export async function detectProtectedDirectory(dirAbsPath: string, dirName: string): Promise<ProtectedDirInfo | null> {
  const lower = dirName.toLowerCase();
  for (const ext of PROTECTED_DIR_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return { name: dirName, reason: `macOS 包或工程目录 (${ext})` };
    }
  }
  for (const { marker, reason } of PROJECT_MARKERS) {
    try {
      await fs.access(path.join(dirAbsPath, marker));
      return { name: dirName, reason };
    } catch {
      // marker absent
    }
  }
  return null;
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function sanitizeSubdir(subdir?: string): string {
  if (!subdir) return '';
  const cleanedSegments = subdir
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && !seg.startsWith('.'))
    .map((seg) => seg.replace(/[<>:"|?*\x00-\x1f]/g, '_'));
  return cleanedSegments.slice(0, 2).join('/');
}

export function sanitizeFileName(proposedName: string | undefined, fallbackOriginalName: string): string {
  const origExt = path.extname(fallbackOriginalName);
  let raw = (proposedName ?? '').trim();
  if (!raw) {
    return fallbackOriginalName;
  }
  raw = path.basename(raw.replace(/\\/g, '/'));
  raw = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
  if (!raw || raw === '.' || raw === '..' || raw.startsWith('.')) {
    return fallbackOriginalName;
  }
  const proposedExt = path.extname(raw);
  if (origExt && proposedExt.toLowerCase() !== origExt.toLowerCase()) {
    raw = `${raw}${origExt}`;
  }
  if (raw.length > 140) {
    const ext = path.extname(raw);
    const stem = raw.slice(0, Math.max(1, 140 - ext.length));
    raw = `${stem}${ext}`;
  }
  return raw;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.heic', '.heif', '.gif', '.bmp', '.tiff', '.tif']);
const DOCUMENT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.rtf',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pages', '.numbers', '.key', '.epub',
]);
const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar']);
const INSTALLER_EXTS = new Set(['.dmg', '.pkg', '.mpkg', '.iso', '.exe', '.msi', '.appimage', '.deb', '.rpm']);
const MEDIA_EXTS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.mp3', '.wav', '.m4a', '.flac', '.aac']);
const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.swift',
  '.c', '.cpp', '.h', '.sh', '.zsh', '.sql', '.html', '.css', '.scss', '.svg',
]);

export function classifyFileKind(ext: string): FileKind {
  const lower = ext.toLowerCase();
  if (lower === '.pdf') return 'pdf';
  if (IMAGE_EXTS.has(lower)) return 'image';
  if (INSTALLER_EXTS.has(lower)) return 'installer';
  if (ARCHIVE_EXTS.has(lower)) return 'archive';
  if (MEDIA_EXTS.has(lower)) return 'media';
  if (CODE_EXTS.has(lower)) return 'code';
  if (DOCUMENT_EXTS.has(lower)) return 'document';
  return 'other';
}

export function supportsThumbnail(kind: FileKind): boolean {
  return kind === 'image' || kind === 'pdf';
}

const TEXT_READABLE_EXTS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml',
  '.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs', '.swift', '.sh', '.sql', '.html', '.css', '.log',
]);

export function isPlainTextReadable(ext: string): boolean {
  return TEXT_READABLE_EXTS.has(ext.toLowerCase());
}

const NOISY_NAME_PATTERNS: RegExp[] = [
  /^(screenshot|screen shot|截屏|屏幕快照|微信图片|wechatimg|wx_camera|img_|dsc_|pxl_|photo_)/i,
  /^(untitled|未命名|新建文本文档|document|image|download|temp|tmp)[\s_-]*\d*$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
];

export function isNoisyFileName(fileName: string): boolean {
  const stem = path.basename(fileName, path.extname(fileName));
  return NOISY_NAME_PATTERNS.some((re) => re.test(stem));
}
