'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { DIRS, getPrisma, getSystemSetting, writeAuditLog } = require('./database');
const { requireAuth } = require('./auth');
const {
  encryptSecret,
  decryptSecret,
  tokenFingerprint,
  redactSecrets,
  safeResolve,
  sanitizeFilename,
  sanitizeSlug,
  extractZipSafely,
  getDirSizeBytes,
  signWorkerRequest,
  buildErrorPayload,
} = require('./security');
const { createNotification, dispatchWebhooks } = require('./notifications');

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, DIRS.uploads),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${sanitizeFilename(file.originalname)}`),
  }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024 },
});

const BOT_TEMPLATES = [
  {
    id: 'basic-python-bot',
    name: 'Basic Python Bot',
    description: 'Simple polling bot reading BOT_TOKEN securely from environment.',
    files: {
      'bot.py': "import os\nimport time\nimport requests\n\nTOKEN = os.environ.get('BOT_TOKEN') or os.environ.get('TELEGRAM_BOT_TOKEN')\nif not TOKEN:\n    raise RuntimeError('BOT_TOKEN environment variable is required')\n\nAPI = f'https://api.telegram.org/bot{TOKEN}'\noffset = 0\nprint('Bot started and listening...')\nwhile True:\n    try:\n        r = requests.get(f'{API}/getUpdates', params={'timeout': 20, 'offset': offset}, timeout=30)\n        data = r.json()\n        for u in data.get('result', []):\n            offset = u['update_id'] + 1\n            msg = u.get('message', {})\n            chat_id = msg.get('chat', {}).get('id')\n            text = msg.get('text', '')\n            if chat_id and text == '/start':\n                requests.post(f'{API}/sendMessage', json={'chat_id': chat_id, 'text': 'Hello! Hosted 24/7 on MHT HOSTER PRO.'}, timeout=10)\n    except Exception as e:\n        print('Polling error:', e)\n        time.sleep(3)\n",
      'requirements.txt': 'requests==2.32.3\n',
    },
  },
  {
    id: 'welcome-bot',
    name: 'Welcome Bot',
    description: 'Greets new group members automatically.',
    files: {
      'bot.py': "import os, time, requests\nTOKEN = os.environ.get('BOT_TOKEN') or os.environ['TELEGRAM_BOT_TOKEN']\nAPI = f'https://api.telegram.org/bot{TOKEN}'\noffset = 0\nprint('Welcome bot online')\nwhile True:\n    try:\n        res = requests.get(f'{API}/getUpdates', params={'timeout': 20, 'offset': offset}, timeout=30).json()\n        for u in res.get('result', []):\n            offset = u['update_id'] + 1\n            msg = u.get('message', {})\n            for m in msg.get('new_chat_members', []):\n                requests.post(f'{API}/sendMessage', json={'chat_id': msg['chat']['id'], 'text': f\"Welcome {m.get('first_name', 'friend')}!\"}, timeout=10)\n    except Exception as e:\n        print('Error:', e)\n        time.sleep(3)\n",
      'requirements.txt': 'requests==2.32.3\n',
    },
  },
  {
    id: 'auto-reply-bot',
    name: 'Auto Reply Bot',
    description: 'Responds to custom keywords cleanly.',
    files: {
      'bot.py': "import os, time, requests\nTOKEN = os.environ.get('BOT_TOKEN') or os.environ['TELEGRAM_BOT_TOKEN']\nAPI = f'https://api.telegram.org/bot{TOKEN}'\nREPLIES = {'/start': 'Auto-reply bot is active.', '/help': 'Send ping or info.', 'ping': 'pong'}\noffset = 0\nwhile True:\n    try:\n        res = requests.get(f'{API}/getUpdates', params={'timeout': 20, 'offset': offset}, timeout=30).json()\n        for u in res.get('result', []):\n            offset = u['update_id'] + 1\n            msg = u.get('message', {})\n            text = (msg.get('text') or '').strip().lower()\n            if text in REPLIES:\n                requests.post(f'{API}/sendMessage', json={'chat_id': msg['chat']['id'], 'text': REPLIES[text]}, timeout=10)\n    except Exception as e:\n        print('Error:', e)\n        time.sleep(3)\n",
      'requirements.txt': 'requests==2.32.3\n',
    },
  },
];

async function getEffectiveBotLimit() {
  const envDefault = Math.max(1, Number(process.env.BOT_LIMIT_PER_USER || 10));
  const setting = await getSystemSetting('botLimitPerUser', null);
  if (setting && typeof setting.value === 'number' && setting.value >= 1) {
    return setting.value;
  }
  return envDefault;
}

async function callBotWorker(method, endpoint, bodyObj = null) {
  const baseUrl = (process.env.BOT_WORKER_URL || 'http://127.0.0.1:8081').replace(/\/+$/, '');
  const bodyString = bodyObj ? JSON.stringify(bodyObj) : '';
  const sigHeaders = signWorkerRequest(bodyString);
  const resp = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...sigHeaders,
    },
    body: bodyObj ? bodyString : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await resp.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!resp.ok) {
    throw new Error(json.error || `Bot worker HTTP ${resp.status}`);
  }
  return json;
}

async function validateTelegramToken(token) {
  const trimmed = String(token || '').trim();
  if (!/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(trimmed)) {
    throw new Error('Telegram bot token format is invalid. Expected format: <digits>:<token_string>.');
  }
  const resp = await fetch(`https://api.telegram.org/bot${trimmed}/getMe`, {
    signal: AbortSignal.timeout(10000),
  });
  const data = await resp.json();
  if (!resp.ok || !data.ok || !data.result) {
    throw new Error(data.description || 'Telegram API rejected this bot token.');
  }
  const me = data.result;
  return {
    telegramBotId: String(me.id),
    botName: me.first_name || me.username,
    botUsername: me.username,
    botLink: me.username ? `https://t.me/${me.username}` : null,
    botAvatarUrl: null,
  };
}

// SAFE inspection — never blindly modifies arbitrary Python source files
function inspectPythonProject(botDir) {
  const tokenRegex = /\b\d{6,12}:[A-Za-z0-9_-]{30,50}\b/;
  const files = [];
  const stack = [botDir];
  while (stack.length) {
    const cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory() && entry.name !== '.venv' && entry.name !== '__pycache__') {
        stack.push(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }

  let hardcodedTokenFiles = [];
  let usesEnvVar = false;
  let usesWebhook = false;
  let usesPolling = false;
  let entryFile = null;
  let dependencies = [];

  for (const full of files) {
    const rel = path.relative(botDir, full).replace(/\\/g, '/');
    if (rel === 'requirements.txt') {
      const raw = fs.readFileSync(full, 'utf8');
      dependencies = raw
        .split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));
    }
    if (full.endsWith('.py')) {
      const base = path.basename(full).toLowerCase();
      if (!entryFile && ['bot.py', 'main.py', 'app.py', 'run.py'].includes(base)) {
        entryFile = rel;
      } else if (!entryFile) {
        entryFile = rel;
      }
      const content = fs.readFileSync(full, 'utf8');
      if (/os\.environ|os\.getenv/.test(content) && /BOT_TOKEN|TELEGRAM_TOKEN|TELEGRAM_BOT_TOKEN|TOKEN/.test(content)) {
        usesEnvVar = true;
      }
      if (/set_webhook|setWebhook|run_webhook/.test(content)) usesWebhook = true;
      if (/getUpdates|start_polling|run_polling|infinity_polling|polling\(/.test(content)) usesPolling = true;
      if (tokenRegex.test(content)) hardcodedTokenFiles.push(rel);
    }
  }

  let tokenConfigNote = '';
  if (usesEnvVar) {
    tokenConfigNote = 'Project reads token from environment variable. BOT_TOKEN and TELEGRAM_BOT_TOKEN are injected securely at runtime.';
  } else if (hardcodedTokenFiles.length > 0) {
    tokenConfigNote = `Hardcoded token pattern detected in ${hardcodedTokenFiles.join(', ')}. Source files were NOT modified automatically. Update your code to read os.environ.get("BOT_TOKEN") for secure deployment.`;
  } else {
    tokenConfigNote = 'No BOT_TOKEN lookup detected. Supply your bot token by reading os.environ.get("BOT_TOKEN") in your startup script.';
  }

  const modeWarning = usesWebhook && usesPolling
    ? 'Both webhook and polling patterns detected. Configure only one mode to prevent Telegram API conflicts.'
    : null;

  return {
    entryFile: entryFile || 'bot.py',
    dependencies,
    hardcodedTokenFiles,
    usesEnvVar,
    runMode: usesWebhook && !usesPolling ? 'webhook' : 'polling',
    tokenConfigNote,
    modeWarning,
    fileCount: files.length,
  };
}

router.get('/templates', (_req, res) => {
  res.json({
    templates: BOT_TEMPLATES.map(t => ({ id: t.id, name: t.name, description: t.description })),
  });
});

router.get('/', async (req, res) => {
  const db = getPrisma();
  const [bots, botLimit] = await Promise.all([
    db.project.findMany({
      where: { userId: req.user.id, type: 'TELEGRAM_BOT' },
      include: { telegramBot: true },
      orderBy: { updatedAt: 'desc' },
    }),
    getEffectiveBotLimit(),
  ]);
  const runningCount = bots.filter(b => b.status === 'RUNNING').length;
  res.json({
    bots: bots.map(b => ({
      ...b,
      telegramBot: b.telegramBot ? { ...b.telegramBot, tokenEncrypted: undefined } : null,
    })),
    botLimit,
    runningCount,
    workerLimitations: `Up to ${botLimit} simultaneous bots per user when worker infrastructure has sufficient CPU/RAM. Run worker.py on a non-sleeping background worker service.`,
  });
});

router.post('/validate-token', async (req, res) => {
  try {
    const info = await validateTelegramToken(req.body.token);
    res.json({ valid: true, bot: info });
  } catch (err) {
    res.status(400).json(buildErrorPayload('Telegram bot token validation failed', err.message));
  }
});

router.post('/', async (req, res) => {
  try {
    const { token, name, templateId } = req.body;
    const db = getPrisma();
    const botLimit = await getEffectiveBotLimit();
    const currentCount = await db.project.count({ where: { userId: req.user.id, type: 'TELEGRAM_BOT' } });
    if (currentCount >= botLimit) {
      return res.status(403).json(buildErrorPayload(`Telegram bot limit reached (${botLimit} bots per user).`));
    }

    const botInfo = await validateTelegramToken(token);
    const projectName = (name || botInfo.botName || botInfo.botUsername).trim().slice(0, 64);
    const slug = `${sanitizeSlug(botInfo.botUsername || projectName)}-${crypto.randomBytes(2).toString('hex')}`;
    const botDir = path.join(DIRS.bots, slug);
    fs.mkdirSync(botDir, { recursive: true });

    let inspection = null;
    if (templateId) {
      const tpl = BOT_TEMPLATES.find(t => t.id === templateId);
      if (tpl) {
        for (const [f, content] of Object.entries(tpl.files)) {
          fs.writeFileSync(safeResolve(botDir, f), content, 'utf8');
        }
        inspection = inspectPythonProject(botDir);
      }
    }

    const sizeBytes = getDirSizeBytes(botDir);
    const project = await db.project.create({
      data: {
        userId: req.user.id,
        name: projectName,
        slug,
        type: 'TELEGRAM_BOT',
        status: 'STOPPED',
        storageBytes: BigInt(sizeBytes),
        telegramBot: {
          create: {
            telegramBotId: botInfo.telegramBotId,
            botName: botInfo.botName,
            botUsername: botInfo.botUsername,
            botLink: botInfo.botLink,
            botAvatarUrl: botInfo.botAvatarUrl,
            tokenEncrypted: encryptSecret(token.trim()),
            tokenFingerprint: tokenFingerprint(token.trim()),
            entryFile: inspection?.entryFile || 'bot.py',
            runMode: inspection?.runMode || 'polling',
            tokenConfigNote: inspection?.tokenConfigNote || null,
            dependenciesJson: inspection?.dependencies || [],
          },
        },
      },
      include: { telegramBot: true },
    });

    await writeAuditLog({ userId: req.user.id, action: 'BOT_CREATED', entityId: project.id, ipAddress: req.ip });
    res.status(201).json({
      bot: { ...project, telegramBot: { ...project.telegramBot, tokenEncrypted: undefined } },
      inspection,
    });
  } catch (err) {
    res.status(400).json(buildErrorPayload('Failed to create Telegram bot project', err.message));
  }
});

router.post('/:projectId/upload', upload.array('files', 30), async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'TELEGRAM_BOT' },
    include: { telegramBot: true },
  });
  if (!project || !project.telegramBot) return res.status(404).json(buildErrorPayload('Bot project not found'));
  if (!req.files || req.files.length === 0) return res.status(400).json(buildErrorPayload('Upload Python files or a ZIP archive'));

  const botDir = path.join(DIRS.bots, project.slug);
  fs.mkdirSync(botDir, { recursive: true });

  try {
    for (const file of req.files) {
      if (path.extname(file.originalname).toLowerCase() === '.zip') {
        extractZipSafely(file.path, botDir, { maxFiles: 300, maxTotalBytes: 60 * 1024 * 1024 });
        fs.unlinkSync(file.path);
      } else {
        const dest = safeResolve(botDir, sanitizeFilename(file.originalname));
        fs.renameSync(file.path, dest);
      }
    }

    const inspection = inspectPythonProject(botDir);
    const sizeBytes = getDirSizeBytes(botDir);

    await db.project.update({ where: { id: project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    await db.telegramBot.update({
      where: { id: project.telegramBot.id },
      data: {
        entryFile: inspection.entryFile,
        runMode: inspection.runMode,
        tokenConfigNote: inspection.tokenConfigNote,
        dependenciesJson: inspection.dependencies,
      },
    });

    res.json({ inspection, storageBytes: sizeBytes });
  } catch (err) {
    for (const f of req.files) {
      if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
    }
    res.status(400).json(buildErrorPayload('Failed to process bot source files', err.message));
  }
});

router.post('/:projectId/start', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'TELEGRAM_BOT' },
    include: { telegramBot: true },
  });
  if (!project || !project.telegramBot) return res.status(404).json(buildErrorPayload('Bot project not found'));

  try {
    const botLimit = await getEffectiveBotLimit();
    const runningCount = await db.project.count({
      where: { userId: req.user.id, type: 'TELEGRAM_BOT', status: 'RUNNING', id: { not: project.id } },
    });
    if (runningCount >= botLimit) {
      return res.status(403).json(buildErrorPayload(`Simultaneous running bot limit reached (${botLimit} bots). Stop another bot or ask admin to increase BOT_LIMIT_PER_USER.`));
    }

    const token = decryptSecret(project.telegramBot.tokenEncrypted);
    const botDir = path.join(DIRS.bots, project.slug);
    const workerRes = await callBotWorker('POST', '/bots/start', {
      botId: project.id,
      slug: project.slug,
      workDir: botDir,
      entryFile: project.telegramBot.entryFile || 'bot.py',
      env: { BOT_TOKEN: token, TELEGRAM_BOT_TOKEN: token, TELEGRAM_TOKEN: token },
    });

    await db.telegramBot.update({
      where: { id: project.telegramBot.id },
      data: { status: 'RUNNING', lastStartedAt: new Date(), deployedAt: project.telegramBot.deployedAt || new Date() },
    });
    await db.project.update({ where: { id: project.id }, data: { status: 'RUNNING' } });
    await createNotification({
      userId: req.user.id,
      type: 'BOT_STARTED',
      title: `Bot Started: ${project.name}`,
      message: `@${project.telegramBot.botUsername} is now running on the worker.`,
      projectId: project.id,
    });
    dispatchWebhooks(req.user.id, 'bot.started', { projectId: project.id, username: project.telegramBot.botUsername });
    res.json({ success: true, status: 'RUNNING', worker: workerRes });
  } catch (err) {
    res.status(503).json(buildErrorPayload('Bot worker service is unavailable or failed to start the bot.', err.message));
  }
});

router.post('/:projectId/stop', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'TELEGRAM_BOT' },
    include: { telegramBot: true },
  });
  if (!project || !project.telegramBot) return res.status(404).json(buildErrorPayload('Bot not found'));

  try {
    await callBotWorker('POST', '/bots/stop', { botId: project.id });
  } catch {
    // mark stopped
  }
  await db.telegramBot.update({ where: { id: project.telegramBot.id }, data: { status: 'STOPPED', lastStoppedAt: new Date() } });
  await db.project.update({ where: { id: project.id }, data: { status: 'STOPPED' } });
  await createNotification({
    userId: req.user.id,
    type: 'BOT_STOPPED',
    title: `Bot Stopped: ${project.name}`,
    message: `@${project.telegramBot.botUsername} was stopped.`,
    projectId: project.id,
  });
  dispatchWebhooks(req.user.id, 'bot.stopped', { projectId: project.id });
  res.json({ success: true, status: 'STOPPED' });
});

router.post('/:projectId/restart', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'TELEGRAM_BOT' },
    include: { telegramBot: true },
  });
  if (!project || !project.telegramBot) return res.status(404).json(buildErrorPayload('Bot not found'));

  try {
    const token = decryptSecret(project.telegramBot.tokenEncrypted);
    await callBotWorker('POST', '/bots/restart', {
      botId: project.id,
      slug: project.slug,
      workDir: path.join(DIRS.bots, project.slug),
      entryFile: project.telegramBot.entryFile || 'bot.py',
      env: { BOT_TOKEN: token, TELEGRAM_BOT_TOKEN: token, TELEGRAM_TOKEN: token },
    });
    await db.telegramBot.update({
      where: { id: project.telegramBot.id },
      data: { status: 'RUNNING', lastRestartAt: new Date(), restartCount: { increment: 1 } },
    });
    await db.project.update({ where: { id: project.id }, data: { status: 'RUNNING' } });
    res.json({ success: true, status: 'RUNNING' });
  } catch (err) {
    res.status(503).json(buildErrorPayload('Failed to restart bot on worker', err.message));
  }
});

router.get('/:projectId/logs', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'TELEGRAM_BOT' },
  });
  if (!project) return res.status(404).json(buildErrorPayload('Bot not found'));

  try {
    const data = await callBotWorker('GET', `/bots/${encodeURIComponent(project.id)}/logs`);
    res.json({ logs: redactSecrets(data.logs || ''), metrics: data.metrics || null });
  } catch (err) {
    res.json({
      logs: `[Worker unreachable: ${err.message}]\nEnsure worker.py is running and BOT_WORKER_URL is configured.`,
      metrics: null,
    });
  }
});

router.delete('/:projectId', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'TELEGRAM_BOT' },
  });
  if (!project) return res.status(404).json(buildErrorPayload('Bot not found'));

  try {
    await callBotWorker('POST', '/bots/stop', { botId: project.id });
  } catch {
    // ignore
  }
  const botDir = path.join(DIRS.bots, project.slug);
  if (fs.existsSync(botDir)) fs.rmSync(botDir, { recursive: true, force: true });
  await db.project.delete({ where: { id: project.id } });
  await writeAuditLog({ userId: req.user.id, action: 'BOT_DELETED', entityId: project.id, ipAddress: req.ip });
  res.json({ success: true });
});

module.exports = { router, BOT_TEMPLATES, inspectPythonProject };
