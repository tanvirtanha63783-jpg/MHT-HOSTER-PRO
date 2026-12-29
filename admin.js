'use strict';

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { DIRS, getPrisma, checkDatabaseHealth, setSystemSetting, getSystemSetting, writeAuditLog } = require('./database');
const { isHttpsRequest } = require('./auth');
const { buildErrorPayload } = require('./security');

const router = express.Router();

const ADMIN_COOKIE = 'mht_admin_session';

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many administrator login attempts. Please wait 15 minutes.' },
});

function getAdminEnvConfig() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const sessionSecret = process.env.ADMIN_SESSION_SECRET || '';
  const configured = Boolean(password && (username || email));
  return { username, password, email, sessionSecret, configured };
}

function getEffectiveAdminSecret() {
  const cfg = getAdminEnvConfig();
  return cfg.sessionSecret || process.env.SESSION_SECRET || process.env.JWT_SECRET || '';
}

function timingSafeEquals(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) {
    // Compare dummy buffer to keep constant-ish timing
    crypto.timingSafeEqual(ba, Buffer.alloc(ba.length));
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

function requireAdminSession(req, res, next) {
  const cfg = getAdminEnvConfig();
  if (!cfg.configured) {
    return res.status(503).json(
      buildErrorPayload(
        'Administrator access is disabled because ADMIN_PASSWORD and ADMIN_USERNAME/ADMIN_EMAIL are not configured in server environment variables.',
        'ADMIN_ENV_NOT_CONFIGURED'
      )
    );
  }
  const secret = getEffectiveAdminSecret();
  if (!secret) {
    return res.status(503).json(buildErrorPayload('ADMIN_SESSION_SECRET is missing on the server.', 'ADMIN_SECRET_MISSING'));
  }

  const token = req.cookies?.[ADMIN_COOKIE];
  if (!token) {
    return res.status(401).json(buildErrorPayload('Administrator authentication required'));
  }
  try {
    const decoded = jwt.verify(token, secret);
    if (decoded.scope !== 'mht_admin') {
      return res.status(403).json(buildErrorPayload('Invalid administrator session scope'));
    }
    req.admin = { username: decoded.sub, email: decoded.email };
    return next();
  } catch {
    res.clearCookie(ADMIN_COOKIE, { path: '/' });
    return res.status(401).json(buildErrorPayload('Administrator session expired or invalid'));
  }
}

router.get('/status', (_req, res) => {
  const cfg = getAdminEnvConfig();
  res.json({
    configured: cfg.configured,
    hasSessionSecret: Boolean(getEffectiveAdminSecret()),
    message: cfg.configured
      ? 'Environment-based administrator authentication is active.'
      : 'Set ADMIN_USERNAME (or ADMIN_EMAIL), ADMIN_PASSWORD, and ADMIN_SESSION_SECRET in Render Environment Variables.',
  });
});

router.post('/login', adminLoginLimiter, async (req, res) => {
  const cfg = getAdminEnvConfig();
  if (!cfg.configured) {
    return res.status(503).json(
      buildErrorPayload(
        'ADMIN_PASSWORD is not configured on the server. Set ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_EMAIL, and ADMIN_SESSION_SECRET in your environment.',
        'ADMIN_ENV_NOT_CONFIGURED'
      )
    );
  }
  const secret = getEffectiveAdminSecret();
  if (!secret) {
    return res.status(503).json(buildErrorPayload('ADMIN_SESSION_SECRET is required for administrator sessions.'));
  }

  const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '').trim();
  const password = String(req.body?.password || '');

  const userOk =
    (cfg.username && timingSafeEquals(identifier.toLowerCase(), cfg.username.toLowerCase())) ||
    (cfg.email && timingSafeEquals(identifier.toLowerCase(), cfg.email.toLowerCase()));
  const passOk = timingSafeEquals(password, cfg.password);

  if (!userOk || !passOk) {
    await writeAuditLog({ action: 'ADMIN_LOGIN_FAILED', ipAddress: req.ip, metadata: { identifier: identifier.slice(0, 48) } });
    return res.status(401).json(buildErrorPayload('Invalid administrator credentials'));
  }

  const token = jwt.sign(
    { scope: 'mht_admin', sub: cfg.username || cfg.email, email: cfg.email || null },
    secret,
    { expiresIn: '4h' }
  );

  res.cookie(ADMIN_COOKIE, token, {
    httpOnly: true,
    secure: isHttpsRequest(req),
    sameSite: 'strict',
    maxAge: 4 * 60 * 60 * 1000,
    path: '/',
  });

  await writeAuditLog({ action: 'ADMIN_LOGIN_SUCCESS', ipAddress: req.ip });
  res.json({
    authenticated: true,
    admin: { username: cfg.username || cfg.email, email: cfg.email || null },
  });
});

router.post('/logout', async (req, res) => {
  res.clearCookie(ADMIN_COOKIE, { path: '/' });
  await writeAuditLog({ action: 'ADMIN_LOGOUT', ipAddress: req.ip });
  res.json({ success: true });
});

router.get('/me', requireAdminSession, (req, res) => {
  res.json({ authenticated: true, admin: req.admin });
});

// Protected Admin Routes
router.use(requireAdminSession);

router.get('/overview', async (_req, res) => {
  const db = getPrisma();
  const [
    totalUsers,
    activeUsers,
    suspendedUsers,
    totalWebsites,
    totalBots,
    runningBots,
    totalApks,
    successfulBuilds,
    failedBuilds,
    failedDeployments,
    dbHealth,
    maintenance,
    botLimitSetting,
  ] = await Promise.all([
    db.user.count(),
    db.user.count({ where: { status: 'ACTIVE' } }),
    db.user.count({ where: { status: 'SUSPENDED' } }),
    db.project.count({ where: { type: 'WEBSITE' } }),
    db.project.count({ where: { type: 'TELEGRAM_BOT' } }),
    db.project.count({ where: { type: 'TELEGRAM_BOT', status: 'RUNNING' } }),
    db.project.count({ where: { type: 'ANDROID_APK' } }),
    db.buildJob.count({ where: { status: 'RUNNING' } }),
    db.buildJob.count({ where: { status: 'FAILED' } }),
    db.deploymentJob.count({ where: { status: 'FAILED' } }),
    checkDatabaseHealth(),
    getSystemSetting('maintenanceMode', { enabled: false, message: '' }),
    getSystemSetting('botLimitPerUser', { value: Number(process.env.BOT_LIMIT_PER_USER || 10) }),
  ]);

  let workerHealth = { status: 'offline' };
  try {
    const resp = await fetch(`${(process.env.BOT_WORKER_URL || 'http://127.0.0.1:8081').replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (resp.ok) workerHealth = await resp.json();
  } catch {
    workerHealth = { status: 'offline' };
  }

  res.json({
    stats: {
      totalUsers,
      activeUsers,
      suspendedUsers,
      totalWebsites,
      totalBots,
      runningBots,
      totalApks,
      successfulBuilds,
      failedBuilds,
      failedDeployments,
      botLimitPerUser: Number(botLimitSetting?.value || process.env.BOT_LIMIT_PER_USER || 10),
    },
    health: {
      database: dbHealth,
      botWorker: workerHealth,
      storage: { healthy: fs.existsSync(DIRS.root), path: DIRS.root },
    },
    maintenance,
  });
});

router.get('/users', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const db = getPrisma();
  const users = await db.user.findMany({
    where: q
      ? {
          OR: [
            { email: { contains: q, mode: 'insensitive' } },
            { username: { contains: q, mode: 'insensitive' } },
            { fullName: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {},
    orderBy: { createdAt: 'desc' },
    take: 150,
    select: {
      id: true,
      email: true,
      username: true,
      fullName: true,
      role: true,
      status: true,
      storageUsedBytes: true,
      createdAt: true,
      lastLoginAt: true,
      _count: { select: { projects: true } },
    },
  });
  res.json({ users });
});

router.patch('/users/:id/status', async (req, res) => {
  const status = req.body.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
  const db = getPrisma();
  const updated = await db.user.update({ where: { id: req.params.id }, data: { status } });
  if (status === 'SUSPENDED') {
    await db.session.updateMany({ where: { userId: req.params.id }, data: { isRevoked: true } });
  }
  await writeAuditLog({ action: `ADMIN_USER_${status}`, entityId: req.params.id, ipAddress: req.ip });
  res.json({ user: { id: updated.id, status: updated.status } });
});

router.delete('/users/:id', async (req, res) => {
  const db = getPrisma();
  await db.user.delete({ where: { id: req.params.id } });
  await writeAuditLog({ action: 'ADMIN_USER_DELETED', entityId: req.params.id, ipAddress: req.ip });
  res.json({ success: true });
});

router.get('/audit-logs', async (_req, res) => {
  const logs = await getPrisma().auditLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { user: { select: { username: true, email: true } } },
  });
  res.json({ logs });
});

router.get('/announcements', async (_req, res) => {
  const list = await getPrisma().announcement.findMany({ orderBy: { createdAt: 'desc' } });
  res.json({ announcements: list });
});

router.post('/announcements', async (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 120);
  const body = String(req.body.body || '').trim().slice(0, 1000);
  const type = ['MAINTENANCE', 'FEATURE', 'UPDATE', 'SECURITY', 'INTERRUPTION'].includes(req.body.type)
    ? req.body.type
    : 'UPDATE';
  if (!title || !body) {
    return res.status(400).json(buildErrorPayload('Announcement title and body are required'));
  }
  const created = await getPrisma().announcement.create({ data: { title, body, type } });
  res.status(201).json({ announcement: created });
});

router.delete('/announcements/:id', async (req, res) => {
  await getPrisma().announcement.delete({ where: { id: req.params.id } });
  res.json({ success: true });
});

router.post('/maintenance', async (req, res) => {
  const enabled = Boolean(req.body.enabled);
  const message = String(req.body.message || 'Scheduled maintenance in progress.').slice(0, 300);
  await setSystemSetting('maintenanceMode', { enabled, message, updatedAt: new Date().toISOString() });
  await writeAuditLog({ action: 'ADMIN_MAINTENANCE_TOGGLED', metadata: { enabled }, ipAddress: req.ip });
  res.json({ enabled, message });
});

router.post('/limits', async (req, res) => {
  const botLimitPerUser = Math.max(1, Math.min(100, Number(req.body.botLimitPerUser || process.env.BOT_LIMIT_PER_USER || 10)));
  const maxUploadMb = Math.max(1, Math.min(500, Number(req.body.maxUploadMb || 50)));
  await setSystemSetting('botLimitPerUser', { value: botLimitPerUser });
  await setSystemSetting('resourceLimits', { maxUploadMb, botLimitPerUser });
  await writeAuditLog({ action: 'ADMIN_LIMITS_UPDATED', metadata: { botLimitPerUser, maxUploadMb }, ipAddress: req.ip });
  res.json({ botLimitPerUser, maxUploadMb });
});

module.exports = { router, getAdminEnvConfig, timingSafeEquals };
