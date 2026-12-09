import path from 'node:path';

export type SensitiveLevel = 'high' | 'medium';

export interface SensitivityResult {
  sensitive: boolean;
  level?: SensitiveLevel;
  reasons: string[];
  /** If true, raw text/OCR must NOT be sent to the model at all */
  blockContent: boolean;
  /** Safe text (either redacted or replacement notice) */
  safeSnippet?: string;
}

const HIGH_RISK_EXTS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ovpn',
  '.ppk',
]);

const HIGH_RISK_FILENAME_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /(^|[^a-z])access[-_]?key(s)?([^a-z]|$)/i, reason: '文件名疑似云服务访问密钥' },
  { re: /(^|[^a-z])secret[-_]?key(s)?([^a-z]|$)/i, reason: '文件名疑似密钥文件' },
  { re: /(^|[^a-z])credentials?([^a-z]|$)/i, reason: '文件名疑似登录凭据' },
  { re: /(^|[^a-z])(password|passwd)(s)?([^a-z]|$)/i, reason: '文件名疑似密码文件' },
  { re: /(recovery|backup)[-_]?code(s)?/i, reason: '文件名疑似账号恢复码' },
  { re: /(private[-_]?key|id_rsa|id_ed25519|id_ecdsa|kubeconfig|\.npmrc|\.netrc|\.pgpass)/i, reason: '文件名疑似私钥或集群/工具凭据' },
  { re: /(^\.env(\.|$)|\.env\.)/i, reason: '环境变量密钥文件' },
  { re: /(密钥|私钥|密码本|恢复码|凭据)/, reason: '文件名含敏感凭据关键词' },
];

const MEDIUM_RISK_FILENAME_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /(身份证|护照|户口本|驾驶证|银行卡|社保|医保缴费|体检报告|征信)/, reason: '文件名疑似个人隐私证件/记录' },
];

const HARD_SECRET_CONTENT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, reason: '检测到 PEM 私钥内容' },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, reason: '检测到 AWS Access Key' },
  { re: /\bAKID[0-9A-Za-z]{20,}\b/, reason: '检测到腾讯云 SecretId' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/, reason: '检测到 GitHub Token' },
  { re: /\bsk-(?:ant-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{24,})\b/, reason: '检测到 API Secret Key' },
  { re: /\bxox[baprs]-[0-9A-Za-z-]{15,}\b/, reason: '检测到 Slack Token' },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, reason: '检测到 Google API Key' },
  { re: /(?:secret[-_\s]?access[-_\s]?key|access[-_\s]?key[-_\s]?id)\s*[,:=]/i, reason: '检测到云服务密钥字段' },
  { re: /(?:["']password["']\s*:\s*["'][^"']{4,}["']|用户名\s*,\s*密码|signin\.aws\.amazon\.com\/console)/i, reason: '检测到明文账号密码或控制台登录凭据' },
  { re: /(?:[0-9a-f]{5}-[0-9a-f]{5}\s+){4,}/i, reason: '检测到批量账号恢复码' },
  { re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s/]{4,}@[^\s/]+/i, reason: '检测到含密码的数据库连接串' },
  { re: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/, reason: '检测到 JWT 认证令牌' },
  { re: /\bssh-(?:rsa|ed25519)\s+AAAA[0-9A-Za-z+/=]{30,}/, reason: '检测到 SSH 密钥内容' },
];

// PII patterns that can be masked in-place so safe document titles remain readable
const CN_ID_CARD_RE = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;
const CN_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const BANK_CARD_RE = /(?<!\d)(?:62\d{14,17})(?!\d)/g;

export function inspectFileNameSensitivity(fileName: string): {
  sensitive: boolean;
  level?: SensitiveLevel;
  reasons: string[];
  skipContentRead: boolean;
} {
  const ext = path.extname(fileName).toLowerCase();
  const reasons: string[] = [];

  if (HIGH_RISK_EXTS.has(ext)) {
    reasons.push(`高危密钥/证书扩展名 (${ext})`);
  }
  for (const { re, reason } of HIGH_RISK_FILENAME_PATTERNS) {
    if (re.test(fileName)) {
      reasons.push(reason);
    }
  }
  if (reasons.length > 0) {
    return { sensitive: true, level: 'high', reasons, skipContentRead: true };
  }

  for (const { re, reason } of MEDIUM_RISK_FILENAME_PATTERNS) {
    if (re.test(fileName)) {
      reasons.push(reason);
    }
  }
  if (reasons.length > 0) {
    return { sensitive: true, level: 'medium', reasons, skipContentRead: false };
  }

  return { sensitive: false, reasons: [], skipContentRead: false };
}

export function sanitizeContentWithSensitivity(
  fileName: string,
  rawText: string | undefined,
): SensitivityResult {
  const nameCheck = inspectFileNameSensitivity(fileName);
  const reasons = [...nameCheck.reasons];

  if (nameCheck.level === 'high') {
    return {
      sensitive: true,
      level: 'high',
      reasons,
      blockContent: true,
      safeSnippet: `[本地隐私守卫已拦截：${reasons[0]}，正文未传给模型]`,
    };
  }

  if (!rawText) {
    return {
      sensitive: nameCheck.sensitive,
      level: nameCheck.level,
      reasons,
      blockContent: false,
      safeSnippet: undefined,
    };
  }

  // Check hard secrets in content (covers screenshots/JS/YAML containing keys or passwords)
  const secretReasons: string[] = [];
  for (const { re, reason } of HARD_SECRET_CONTENT_PATTERNS) {
    if (re.test(rawText)) {
      secretReasons.push(reason);
    }
  }
  if (secretReasons.length > 0) {
    const merged = Array.from(new Set([...reasons, ...secretReasons]));
    return {
      sensitive: true,
      level: 'high',
      reasons: merged,
      blockContent: true,
      safeSnippet: `[本地隐私守卫已拦截：${secretReasons[0]}，正文未传给模型]`,
    };
  }

  // Check PII and mask in-place while preserving non-sensitive context
  let masked = rawText;
  const piiReasons: string[] = [];

  const afterId = masked.replace(CN_ID_CARD_RE, '[已脱敏证件号]');
  if (afterId !== masked) {
    masked = afterId;
    piiReasons.push('正文中身份证号已本地脱敏');
  }
  const afterBank = masked.replace(BANK_CARD_RE, '[已脱敏银行卡号]');
  if (afterBank !== masked) {
    masked = afterBank;
    piiReasons.push('正文中银行卡号已本地脱敏');
  }
  // Only treat mobile number as PII signal if combined with filename PII or ID/bank card
  if (piiReasons.length > 0 || nameCheck.level === 'medium') {
    const afterMobile = masked.replace(CN_MOBILE_RE, '[已脱敏手机号]');
    if (afterMobile !== masked) {
      masked = afterMobile;
      piiReasons.push('正文中手机号已本地脱敏');
    }
  }

  if (piiReasons.length > 0 || nameCheck.level === 'medium') {
    return {
      sensitive: true,
      level: 'medium',
      reasons: Array.from(new Set([...reasons, ...piiReasons])),
      blockContent: false,
      safeSnippet: masked,
    };
  }

  return {
    sensitive: false,
    reasons: [],
    blockContent: false,
    safeSnippet: rawText,
  };
}
