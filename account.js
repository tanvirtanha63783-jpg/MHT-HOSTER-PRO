'use strict';

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { z } = require('zod');
const { DIRS, getPrisma, writeAuditLog } = require('./database');
const { requireAuth, sanitizeUser } = require('./auth');
const { hashToken, sanitizeFilename, buildErrorPayload } = require('./security');

const router = express.Router();
router.use(requireAuth);

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, DIRS.avatars),
    filename: (req, file, cb) => {
      const ext = path.extname(sanitizeFilename(file.originalname)).toLowerCase() || '.png';
      cb(null, `${req.user.id}-${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype)) {
      return cb(new Error('Only PNG, JPEG, or WebP images are allowed'));
    }
    cb(null, true);
  },
});

const settingsSchema = z.object({
  fullName: z.string().min(1).max(80).optional(),
  theme: z.enum(['dark', 'light', 'auto']).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  language: z.enum(['en', 'bn']).optional(),
  timezone: z.string().min(1).max(64).optional(),
  performanceMode: z.enum(['high', 'balanced', 'lite']).optional(),
  compactNav: z.boolean().optional(),
  emailNotify: z.boolean().optional(),
  dashboardLayout: z.record(z.any()).optional(),
});

const passwordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

router.get('/dashboard', async (req, res) => {
  try {
    const db = getPrisma();
    const userId = req.user.id;
    const [projects, deployments, builds, notifications, activities] = await Promise.all([
      db.project.findMany({
        where: { userId },
        include: { website: true, telegramBot: true, apkProject: true },
        orderBy: { updatedAt: 'desc' },
      }),
      db.deploymentJob.findMany({
        where: { userId },
        orderBy: { startedAt: 'desc' },
        take: 10,
      }),
      db.buildJob.findMany({
        where: { userId },
        orderBy: { startedAt: 'desc' },
        take: 20,
      }),
      db.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 8,
      }),
      db.auditLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 12,
      }),
    ]);

    const websites = projects.filter(p => p.type === 'WEBSITE');
    const bots = projects.filter(p => p.type === 'TELEGRAM_BOT');
    const apks = projects.filter(p => p.type === 'ANDROID_APK');

    const activeServices = projects.filter(p => p.status === 'RUNNING').length;
    const stoppedServices = projects.filter(p => ['STOPPED', 'PENDING'].includes(p.status)).length;
    const successfulBuilds = builds.filter(b => b.status === 'RUNNING' || b.stage === 'Completed').length;
    const failedBuilds = builds.filter(b => b.status === 'FAILED').length;
    const totalStorageBytes = projects.reduce((acc, p) => acc + Number(p.storageBytes || 0), 0);
    const totalBotUptimeSec = bots.reduce((acc, p) => acc + Number(p.telegramBot?.uptimeSeconds || 0), 0);

    const botCpuValues = bots.map(b => b.telegramBot?.cpuPercent).filter(v => typeof v === 'number');
    const botMemValues = bots.map(b => b.telegramBot?.memoryMb).filter(v => typeof v === 'number');

    const sub = await db.subscription.findFirst({
      where: { userId, status: 'active' },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      user: sanitizeUser(req.user),
      stats: {
        totalWebsites: websites.length,
        totalBots: bots.length,
        totalApkProjects: apks.length,
        activeServices,
        stoppedServices,
        totalDeployments: deployments.length,
        successfulBuilds,
        failedBuilds,
        storageUsedBytes: totalStorageBytes,
        storageLimitBytes: (sub?.storageLimitMb || 500) * 1024 * 1024,
        cpuPercent: botCpuValues.length ? Number((botCpuValues.reduce((a, b) => a + b, 0) / botCpuValues.length).toFixed(1)) : null,
        ramMb: botMemValues.length ? Number(botMemValues.reduce((a, b) => a + b, 0).toFixed(1)) : null,
        bandwidthBytes: null, // Clearly marked unavailable unless reverse proxy reports egress
        totalBotUptimeSec,
      },
      recentDeployments: deployments,
      recentNotifications: notifications,
      recentActivities: activities,
      subscription: sub,
    });
  } catch (err) {
    console.error('[DASHBOARD_ERROR]', err.message);
    res.status(500).json(buildErrorPayload('Failed to load dashboard data', err.message));
  }
});

router.patch('/settings', async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Invalid account settings', parsed.error.issues.map(i => i.message).join('; ')));
  }
  const db = getPrisma();
  const updated = await db.user.update({
    where: { id: req.user.id },
    data: parsed.data,
  });
  await writeAuditLog({ userId: req.user.id, action: 'ACCOUNT_SETTINGS_UPDATED', ipAddress: req.ip });
  res.json({ user: sanitizeUser(updated) });
});

router.post('/avatar', avatarUpload.single('avatar'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json(buildErrorPayload('Please upload an image file (PNG, JPEG, or WebP)'));
  }
  const avatarUrl = `/api/account/avatar/${req.file.filename}`;
  const db = getPrisma();
  const updated = await db.user.update({
    where: { id: req.user.id },
    data: { avatarUrl },
  });
  res.json({ user: sanitizeUser(updated), avatarUrl });
});

router.get('/avatar/:filename', (req, res) => {
  const safeName = sanitizeFilename(req.params.filename);
  const fullPath = path.join(DIRS.avatars, safeName);
  if (!fs.existsSync(fullPath)) return res.status(404).end();
  res.sendFile(fullPath);
});

router.post('/change-password', async (req, res) => {
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Invalid password input (new password min 8 chars)'));
  }
  const db = getPrisma();
  const valid = await bcrypt.compare(parsed.data.currentPassword, req.user.passwordHash);
  if (!valid) {
    return res.status(400).json(buildErrorPayload('Current password is incorrect'));
  }
  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  await db.user.update({ where: { id: req.user.id }, data: { passwordHash } });
  await db.notification.create({
    data: {
      userId: req.user.id,
      type: 'SECURITY_ALERT',
      title: 'Password Changed',
      message: 'Your account password was changed successfully.',
    },
  });
  await writeAuditLog({ userId: req.user.id, action: 'ACCOUNT_PASSWORD_CHANGED', ipAddress: req.ip });
  res.json({ success: true, message: 'Password updated successfully' });
});

router.get('/sessions', async (req, res) => {
  const db = getPrisma();
  const sessions = await db.session.findMany({
    where: { userId: req.user.id, isRevoked: false, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: 'desc' },
    select: {
      id: true,
      deviceLabel: true,
      ipAddress: true,
      createdAt: true,
      lastUsedAt: true,
      expiresAt: true,
    },
  });
  const currentId = req.session?.id || null;
  res.json({
    sessions: sessions.map(s => ({ ...s, isCurrent: s.id === currentId })),
  });
});

router.delete('/sessions/:id', async (req, res) => {
  const db = getPrisma();
  const updated = await db.session.updateMany({
    where: { id: req.params.id, userId: req.user.id },
    data: { isRevoked: true },
  });
  if (updated.count === 0) {
    return res.status(404).json(buildErrorPayload('Session not found'));
  }
  await writeAuditLog({ userId: req.user.id, action: 'SESSION_REVOKED', entityId: req.params.id, ipAddress: req.ip });
  res.json({ success: true });
});

router.get('/activity', async (req, res) => {
  const db = getPrisma();
  const logs = await db.auditLog.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ activities: logs });
});

// API Keys Management
router.get('/api-keys', async (req, res) => {
  const db = getPrisma();
  const keys = await db.apiKey.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      permissions: true,
      usageCount: true,
      lastUsedAt: true,
      revokedAt: true,
      createdAt: true,
    },
  });
  res.json({ apiKeys: keys });
});

router.post('/api-keys', async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 64);
  const permissions = Array.isArray(req.body.permissions)
    ? req.body.permissions.filter(p => typeof p === 'string').slice(0, 20)
    : ['read', 'deploy'];
  if (!name) {
    return res.status(400).json(buildErrorPayload('API key name is required'));
  }
  const secretKey = `mht_${crypto.randomBytes(24).toString('hex')}`;
  const keyHash = hashToken(secretKey);
  const keyPrefix = secretKey.slice(0, 12);

  const db = getPrisma();
  const created = await db.apiKey.create({
    data: {
      userId: req.user.id,
      name,
      keyPrefix,
      keyHash,
      permissions,
    },
  });

  await writeAuditLog({ userId: req.user.id, action: 'API_KEY_CREATED', entityId: created.id, ipAddress: req.ip });
  // Returned only once!
  res.status(201).json({
    apiKey: {
      id: created.id,
      name: created.name,
      keyPrefix: created.keyPrefix,
      permissions: created.permissions,
      createdAt: created.createdAt,
    },
    secret: secretKey,
    warning: 'Copy this secret key now. It will not be shown again.',
  });
});

router.delete('/api-keys/:id', async (req, res) => {
  const db = getPrisma();
  const updated = await db.apiKey.updateMany({
    where: { id: req.params.id, userId: req.user.id },
    data: { revokedAt: new Date() },
  });
  if (updated.count === 0) {
    return res.status(404).json(buildErrorPayload('API key not found'));
  }
  await writeAuditLog({ userId: req.user.id, action: 'API_KEY_REVOKED', entityId: req.params.id, ipAddress: req.ip });
  res.json({ success: true });
});

// Global Search
router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  if (!q) return res.json({ projects: [], notifications: [], settings: [] });
  const db = getPrisma();
  const [projects, notifications] = await Promise.all([
    db.project.findMany({
      where: {
        userId: req.user.id,
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { slug: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      },
      take: 15,
    }),
    db.notification.findMany({
      where: {
        userId: req.user.id,
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { message: { contains: q, mode: 'insensitive' } },
        ],
      },
      take: 8,
    }),
  ]);
  res.json({ projects, notifications });
});

module.exports = { router };
