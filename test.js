'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');

const {
  encryptSecret,
  decryptSecret,
  redactSecrets,
  safeResolve,
  sanitizeFilename,
  sanitizeSlug,
  signWebhookPayload,
  isSafeExternalUrl,
  generateErrorId,
} = require('./security');

test('AES-256-GCM encrypt and decrypt roundtrip', () => {
  const secret = '1234567890:AAFakeTokenForUnitTestingOnly1234567890';
  const encrypted = encryptSecret(secret);
  assert.notEqual(encrypted, secret);
  assert.equal(encrypted.split(':').length, 3);
  assert.equal(decryptSecret(encrypted), secret);
});

test('redactSecrets masks Telegram tokens and Bearer keys', () => {
  const raw = 'Error calling https://api.telegram.org/bot123456789:AAExampleSecretTokenValue123456789012/getMe Bearer abcdefghijklmnopqrstuvwxyz12345';
  const cleaned = redactSecrets(raw);
  assert.ok(!cleaned.includes('AAExampleSecretTokenValue123456789012'));
  assert.ok(cleaned.includes('[REDACTED_TELEGRAM_TOKEN]'));
  assert.ok(cleaned.includes('[REDACTED_TOKEN]'));
});

test('safeResolve blocks path traversal attacks', () => {
  const base = path.join(os.tmpdir(), 'mht-test-base');
  fs.mkdirSync(base, { recursive: true });
  assert.ok(safeResolve(base, 'index.html').startsWith(base));
  assert.throws(() => safeResolve(base, '../../etc/passwd'), /Path traversal/);
  assert.throws(() => safeResolve(base, '../secret.env'), /Path traversal/);
});

test('sanitizeFilename and sanitizeSlug strip unsafe characters', () => {
  assert.equal(sanitizeFilename('../evil/file?.js'), '___evil_file_.js');
  assert.equal(sanitizeSlug('My Awesome Site!!'), 'my-awesome-site');
});

test('isSafeExternalUrl blocks SSRF private and localhost targets', () => {
  assert.equal(isSafeExternalUrl('http://127.0.0.1:8080/hook'), false);
  assert.equal(isSafeExternalUrl('http://localhost/admin'), false);
  assert.equal(isSafeExternalUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeExternalUrl('http://192.168.1.5/hook'), false);
  assert.equal(isSafeExternalUrl('https://example.com/webhook'), true);
});

test('signWebhookPayload produces deterministic SHA-256 signature', () => {
  const sig1 = signWebhookPayload('secret', '{"hello":"world"}');
  const sig2 = signWebhookPayload('secret', '{"hello":"world"}');
  assert.equal(sig1, sig2);
  assert.ok(sig1.startsWith('sha256='));
});

test('generateErrorId produces ERR- prefixed unique identifiers', () => {
  const id1 = generateErrorId();
  const id2 = generateErrorId();
  assert.ok(id1.startsWith('ERR-'));
  assert.notEqual(id1, id2);
});

test('admin environment verification refuses missing ADMIN_PASSWORD', () => {
  const prev = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  const { getAdminEnvConfig, timingSafeEquals } = require('./admin');
  const cfg = getAdminEnvConfig();
  assert.equal(cfg.configured, false);
  assert.equal(timingSafeEquals('secret123', 'secret123'), true);
  assert.equal(timingSafeEquals('secret123', 'secret124'), false);
  assert.equal(timingSafeEquals('short', 'muchlonger'), false);
  if (prev !== undefined) process.env.ADMIN_PASSWORD = prev;
});

test('telegram inspectPythonProject does not mutate arbitrary source files', () => {
  const { inspectPythonProject } = require('./telegram');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mht-bot-inspect-'));
  const sample = "import os\nTOKEN = '123456789:AAExampleSecretTokenValue123456789012'\nprint('bot')\n";
  fs.writeFileSync(path.join(dir, 'bot.py'), sample, 'utf8');
  fs.writeFileSync(path.join(dir, 'requirements.txt'), 'requests==2.32.3\n', 'utf8');

  const result = inspectPythonProject(dir);
  assert.equal(result.entryFile, 'bot.py');
  assert.deepEqual(result.dependencies, ['requests==2.32.3']);
  assert.deepEqual(result.hardcodedTokenFiles, ['bot.py']);
  // Ensure source file was NOT blindly rewritten
  assert.equal(fs.readFileSync(path.join(dir, 'bot.py'), 'utf8'), sample);
  fs.rmSync(dir, { recursive: true, force: true });
});
