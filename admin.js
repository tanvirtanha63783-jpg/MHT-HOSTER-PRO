'use strict';

const express = require('express');
const fs = require('fs');
const { DIRS, getPrisma, checkDatabaseHealth, setSystemSetting, getSystemSetting, writeAuditLog } = require('./database');
const { requireAuth, requireAdmin } = require('./auth');
const { buildErrorPayload } = require('./security');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.get('/overview', async (_req, res) => {
  const db = getPrisma();
  const [
    totalUsers,
    activeUsers,
    suspendedUsers,
    totalWebsites,
    totalBots,
    totalApks,
    failedDeployments,
    dbHealth,
    maintenance,
  ] = await Promise.all([
    db.user.count(),
    db.user.count({ where: { status: 'ACTIVE' } }),
    db.user.count({ where: { status: 'SUSPENDED' } }),
    db.project.count({ where: { type: 'WEBSITE' } }),
    db.project.count({ where: { type: 'TELEGRAM_BOT' } }),
    db.project.count({ where: { type: 'ANDROID_APK' } }),
    db.deploymentJob.count({ where: { status: 'FAILED' } }),
    checkDatabaseHealth(),
    getSystemSetting('maintenanceMode', { enabled: false, message: '' }),
  ]);

  let workerHealth = { status: 'unreachable' };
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
      totalApks,
      failedDeployments,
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
    take: 100,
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
  if (req.params.id === req.user.id) {
    return res.status(400).json(buildErrorPayload('You cannot suspend your own administrator account'));
  }
  const db = getPrisma();
  const updated = await db.user.update({ where: { id: req.params.id }, data: { status } });
  if (status === 'SUSPENDED') {
    await db.session.updateMany({ where: { userId: req.params.id }, data: { isRevoked: true } });
  }
  await writeAuditLog({ userId: req.user.id, action: `ADMIN_USER_${status}`, entityId: req.params.id, ipAddress: req.ip });
  res.json({ user: { id: updated.id, status: updated.status } });
});

router.delete('/users/:id', async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json(buildErrorPayload('You cannot delete your own administrator account'));
  }
  const db = getPrisma();
  await db.user.delete({ where: { id: req.params.id } });
  await writeAuditLog({ userId: req.user.id, action: 'ADMIN_USER_DELETED', entityId: req.params.id, ipAddress: req.ip });
  res.json({ success: true });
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
  await writeAuditLog({ userId: req.user.id, action: 'ADMIN_MAINTENANCE_TOGGLED', metadata: { enabled }, ipAddress: req.ip });
  res.json({ enabled, message });
});

router.get('/abuse-reports', async (_req, res) => {
  const reports = await getPrisma().abuseReport.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
  res.json({ reports });
});

router.post('/limits', async (req, res) => {
  const maxUploadMb = Math.max(1, Math.min(500, Number(req.body.maxUploadMb || 50)));
  await setSystemSetting('resourceLimits', { maxUploadMb });
  res.json({ maxUploadMb });
});

module.exports = { router };
