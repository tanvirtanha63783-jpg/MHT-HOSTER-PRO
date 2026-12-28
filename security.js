'use strict';

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const net = require('net');
const AdmZip = require('adm-zip');

const ALGORITHM = 'aes-256-gcm';

function getEncryptionKey() {
  const raw = process.env.ENCRYPTION_KEY || '';
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.createHash('sha256').update(raw || 'mht-dev-fallback-change-in-production').digest();
}

function encryptSecret(plaintext) {
  if (plaintext === undefined || plaintext === null) return '';
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format');
  }
  const [ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function tokenFingerprint(token) {
  const s = String(token || '');
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function redactSecrets(text) {
  if (!text) return '';
  let out = String(text);
  // Telegram bot tokens: <digits>:<35+ chars>
  out = out.replace(/\b\d{6,12}:[A-Za-z0-9_-]{30,50}\b/g, '[REDACTED_TELEGRAM_TOKEN]');
  // Bearer tokens / API keys
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, '$1[REDACTED_TOKEN]');
  out = out.replace(/((?:api[_-]?key|secret|password|token)\s*[:=]\s*['"]?)([^'"\s&]{8,})/gi, '$1[REDACTED]');
  // Render API keys
  out = out.replace(/\brnd_[A-Za-z0-9]{16,}\b/g, '[REDACTED_RENDER_KEY]');
  return out;
}

function safeResolve(baseDir, userPath) {
  const resolvedBase = path.resolve(baseDir);
  const cleaned = String(userPath || '').replace(/\0/g, '').replace(/\\/g, '/');
  const target = path.resolve(resolvedBase, cleaned.replace(/^\/+/, ''));
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    const err = new Error('Path traversal attempt blocked');
    err.code = 'PATH_TRAVERSAL';
    err.status = 403;
    throw err;
  }
  return target;
}

function sanitizeFilename(name) {
  return String(name || 'file')
    .replace(/\0/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 128);
}

function sanitizeSlug(name) {
  const base = String(name || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'project';
}

function extractZipSafely(zipPath, destDir, opts = {}) {
  const maxFiles = opts.maxFiles || 500;
  const maxTotalBytes = opts.maxTotalBytes || 100 * 1024 * 1024;
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();

  if (entries.length > maxFiles) {
    throw new Error(`ZIP exceeds maximum allowed file count (${maxFiles})`);
  }

  let totalBytes = 0;
  const extracted = [];
  fs.mkdirSync(destDir, { recursive: true });

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (entryName.includes('..') || path.isAbsolute(entryName) || entryName.includes('\0')) {
      throw new Error(`Unsafe path detected in ZIP: ${entryName}`);
    }
    if (entryName.startsWith('__MACOSX/') || entryName === '.DS_Store') {
      continue;
    }

    const declaredSize = entry.header ? entry.header.size : 0;
    totalBytes += declaredSize;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`ZIP exceeds maximum extracted size (${Math.round(maxTotalBytes / (1024 * 1024))} MB)`);
    }

    const targetPath = safeResolve(destDir, entryName);
    if (entry.isDirectory) {
      fs.mkdirSync(targetPath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      const data = entry.getData();
      if (data.length > maxTotalBytes) {
        throw new Error('ZIP entry exceeds maximum allowed size');
      }
      fs.writeFileSync(targetPath, data);
      extracted.push(entryName);
    }
  }

  return { count: extracted.length, totalBytes, files: extracted };
}

function getDirSizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          total += fs.statSync(full).size;
        }
      } catch {
        // ignore transient errors
      }
    }
  }
  return total;
}

function generateCsrfToken() {
  return crypto.randomBytes(24).toString('hex');
}

function generateErrorId() {
  return `ERR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function signWebhookPayload(secret, bodyString) {
  const hmac = crypto.createHmac('sha256', String(secret)).update(bodyString).digest('hex');
  return `sha256=${hmac}`;
}

function isSafeExternalUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  if (net.isIPv4(host)) {
    const parts = host.split('.').map(Number);
    if (
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    ) {
      return false;
    }
  }
  return true;
}

function buildErrorPayload(userMessage, technicalCause, extra = {}) {
  return {
    errorId: generateErrorId(),
    message: userMessage,
    cause: technicalCause ? redactSecrets(technicalCause) : undefined,
    timestamp: new Date().toISOString(),
    ...extra,
  };
}

function signWorkerRequest(bodyString) {
  const secret = process.env.WORKER_SHARED_SECRET || 'mht-worker-dev-secret';
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${bodyString}`).digest('hex');
  return { 'X-MHT-Timestamp': ts, 'X-MHT-Signature': sig };
}

module.exports = {
  encryptSecret,
  decryptSecret,
  hashToken,
  tokenFingerprint,
  redactSecrets,
  safeResolve,
  sanitizeFilename,
  sanitizeSlug,
  extractZipSafely,
  getDirSizeBytes,
  generateCsrfToken,
  generateErrorId,
  signWebhookPayload,
  isSafeExternalUrl,
  buildErrorPayload,
  signWorkerRequest,
};
