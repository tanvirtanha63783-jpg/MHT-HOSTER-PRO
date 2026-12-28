'use strict';

const express = require('express');
const os = require('os');
const { getPrisma } = require('./database');
const { requireAuth } = require('./auth');
const { isSafeExternalUrl, buildErrorPayload } = require('./security');
const { createNotification } = require('./notifications');

const router = express.Router();
router.use(requireAuth);

async function checkWebsiteUrl(project, liveUrl) {
  const start = Date.now();
  let isOnline = false;
  let httpStatus = null;
  let sslValid = null;
  let errorMessage = null;

  const targetUrl = liveUrl.startsWith('/')
    ? `${process.env.APP_URL || `http://127.0.0.1:${process.env.PORT || 3000}`}${liveUrl}`
    : liveUrl;

  try {
    if (!targetUrl.startsWith('http://127.0.0.1') && !isSafeExternalUrl(targetUrl)) {
      throw new Error('Blocked unsafe monitor URL');
    }
    const resp = await fetch(targetUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
      redirect: 'follow',
    });
    httpStatus = resp.status;
    isOnline = resp.status >= 200 && resp.status < 500;
    sslValid = targetUrl.startsWith('https://') ? true : null;
  } catch (err) {
    errorMessage = err.message;
  }

  const responseTimeMs = Date.now() - start;
  const db = getPrisma();
  const record = await db.monitorCheck.create({
    data: {
      projectId: project.id,
      isOnline,
      httpStatus,
      responseTimeMs,
      sslValid,
      errorMessage,
    },
  });

  if (!isOnline) {
    await createNotification({
      userId: project.userId,
      type: 'DEPLOY_FAILURE',
      title: `Website Down: ${project.name}`,
      message: errorMessage || `HTTP ${httpStatus || 'timeout'}`,
      projectId: project.id,
    });
  }
  return record;
}

router.get('/websites', async (req, res) => {
  const db = getPrisma();
  const websites = await db.project.findMany({
    where: { userId: req.user.id, type: 'WEBSITE' },
    include: {
      website: true,
      monitors: { orderBy: { checkedAt: 'desc' }, take: 20 },
    },
  });

  const summary = websites.map(p => {
    const checks = p.monitors || [];
    const upCount = checks.filter(c => c.isOnline).length;
    const uptimePercent = checks.length ? Number(((upCount / checks.length) * 100).toFixed(1)) : null;
    const latest = checks[0] || null;
    return {
      projectId: p.id,
      name: p.name,
      liveUrl: p.website?.liveUrl || null,
      intervalSec: p.website?.monitorIntervalSec || 300,
      uptimePercent,
      latest,
      history: checks,
    };
  });

  res.json({ websites: summary });
});

router.post('/websites/:projectId/check', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' },
    include: { website: true },
  });
  if (!project || !project.website?.liveUrl) {
    return res.status(400).json(buildErrorPayload('Website is not deployed with a live URL yet'));
  }
  const result = await checkWebsiteUrl(project, project.website.liveUrl);
  res.json({ check: result });
});

router.get('/analytics', async (req, res) => {
  const db = getPrisma();
  const userId = req.user.id;
  const [projects, deployments, builds, monitors] = await Promise.all([
    db.project.findMany({ where: { userId }, include: { telegramBot: true } }),
    db.deploymentJob.findMany({ where: { userId }, orderBy: { startedAt: 'desc' }, take: 30 }),
    db.buildJob.findMany({ where: { userId }, orderBy: { startedAt: 'desc' }, take: 30 }),
    db.monitorCheck.findMany({
      where: { project: { userId } },
      orderBy: { checkedAt: 'desc' },
      take: 60,
    }),
  ]);

  const totalStorageBytes = projects.reduce((sum, p) => sum + Number(p.storageBytes || 0), 0);
  const totalUptimeSec = projects
    .filter(p => p.telegramBot)
    .reduce((sum, p) => sum + Number(p.telegramBot.uptimeSeconds || 0), 0);

  const avgResponseMs = monitors.length
    ? Math.round(monitors.reduce((s, m) => s + (m.responseTimeMs || 0), 0) / monitors.length)
    : null;

  const uptimePct = monitors.length
    ? Number(((monitors.filter(m => m.isOnline).length / monitors.length) * 100).toFixed(1))
    : null;

  res.json({
    metrics: {
      storageUsedBytes: totalStorageBytes,
      buildMinutesUsed: req.user.buildMinutesUsed || 0,
      activeServices: projects.filter(p => p.status === 'RUNNING').length,
      totalBotUptimeSec: totalUptimeSec,
      avgWebsiteResponseMs: avgResponseMs,
      websiteAvailabilityPct: uptimePct,
      bandwidthBytes: null,
      hostCpuLoad: os.loadavg()[0] ? Number(os.loadavg()[0].toFixed(2)) : null,
      hostMemUsedPct: Number((((os.totalmem() - os.freemem()) / os.totalmem()) * 100).toFixed(1)),
      unavailableNotes: {
        bandwidthBytes: 'Requires upstream reverse-proxy egress metering.',
      },
    },
    deployments,
    builds,
    monitors,
  });
});

// Unified Terminal Log Viewer (never exposes secrets or shell access)
router.get('/logs', async (req, res) => {
  const db = getPrisma();
  const severity = String(req.query.severity || '').toUpperCase();
  const search = String(req.query.q || '').trim().toLowerCase();

  const [deploys, builds] = await Promise.all([
    db.deploymentJob.findMany({ where: { userId: req.user.id }, orderBy: { startedAt: 'desc' }, take: 20 }),
    db.buildJob.findMany({ where: { userId: req.user.id }, orderBy: { startedAt: 'desc' }, take: 20 }),
  ]);

  let entries = [];
  for (const d of deploys) {
    entries.push({
      id: d.id,
      source: 'DEPLOY',
      severity: d.status === 'FAILED' ? 'ERROR' : 'INFO',
      stage: d.stage,
      timestamp: d.startedAt,
      text: d.logs || `${d.stage} (${d.status})`,
    });
  }
  for (const b of builds) {
    entries.push({
      id: b.id,
      source: 'APK_BUILD',
      severity: b.status === 'FAILED' ? 'ERROR' : 'INFO',
      stage: b.stage,
      timestamp: b.startedAt,
      text: b.logs || `${b.stage} (${b.status})`,
    });
  }

  if (severity && ['ERROR', 'INFO'].includes(severity)) {
    entries = entries.filter(e => e.severity === severity);
  }
  if (search) {
    entries = entries.filter(e => e.text.toLowerCase().includes(search) || e.stage.toLowerCase().includes(search));
  }
  entries.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  res.json({ logs: entries });
});

module.exports = { router, checkWebsiteUrl };
