'use strict';

const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { getPrisma } = require('./database');
const { requireAuth } = require('./auth');
const { encryptSecret, decryptSecret, signWebhookPayload, isSafeExternalUrl, buildErrorPayload } = require('./security');

const router = express.Router();
router.use(requireAuth);

async function createNotification({ userId, type = 'SYSTEM', title, message, projectId = null }) {
  try {
    const db = getPrisma();
    return await db.notification.create({
      data: { userId, type, title, message, projectId },
    });
  } catch (err) {
    console.error('[NOTIFY_ERROR]', err.message);
    return null;
  }
}

async function dispatchWebhooks(userId, event, payload) {
  try {
    const db = getPrisma();
    const hooks = await db.webhook.findMany({
      where: { userId, isActive: true, events: { has: event } },
    });
    const bodyString = JSON.stringify({ event, timestamp: new Date().toISOString(), data: payload });

    for (const hook of hooks) {
      if (!isSafeExternalUrl(hook.url)) continue;
      let secret = '';
      try {
        secret = decryptSecret(hook.secretEncrypted);
      } catch {
        continue;
      }
      const sig = signWebhookPayload(secret, bodyString);
      let statusCode = null;
      let success = false;
      let error = null;

      try {
        const resp = await fetch(hook.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-MHT-Event': event,
            'X-MHT-Signature': sig,
          },
          body: bodyString,
          signal: AbortSignal.timeout(8000),
        });
        statusCode = resp.status;
        success = resp.ok;
        if (!resp.ok) error = `HTTP ${resp.status}`;
      } catch (err) {
        error = err.message;
      }

      await db.webhookDelivery.create({
        data: {
          webhookId: hook.id,
          event,
          payloadJson: payload,
          statusCode,
          success,
          error,
        },
      });
    }
  } catch (err) {
    console.error('[WEBHOOK_DISPATCH_ERROR]', err.message);
  }
}

// Notifications endpoints
router.get('/', async (req, res) => {
  const db = getPrisma();
  const notifications = await db.notification.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const unreadCount = notifications.filter(n => !n.isRead).length;
  res.json({ notifications, unreadCount });
});

router.patch('/:id/read', async (req, res) => {
  const db = getPrisma();
  await db.notification.updateMany({
    where: { id: req.params.id, userId: req.user.id },
    data: { isRead: true },
  });
  res.json({ success: true });
});

router.post('/read-all', async (req, res) => {
  const db = getPrisma();
  await db.notification.updateMany({
    where: { userId: req.user.id, isRead: false },
    data: { isRead: true },
  });
  res.json({ success: true });
});

router.delete('/:id', async (req, res) => {
  const db = getPrisma();
  await db.notification.deleteMany({
    where: { id: req.params.id, userId: req.user.id },
  });
  res.json({ success: true });
});

// Announcements
router.get('/announcements', async (req, res) => {
  const db = getPrisma();
  const dismissed = await db.dismissedAnnouncement.findMany({
    where: { userId: req.user.id },
    select: { announcementId: true },
  });
  const dismissedIds = dismissed.map(d => d.announcementId);
  const now = new Date();
  const announcements = await db.announcement.findMany({
    where: {
      isActive: true,
      id: { notIn: dismissedIds.length ? dismissedIds : ['__none__'] },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });
  res.json({ announcements });
});

router.post('/announcements/:id/dismiss', async (req, res) => {
  const db = getPrisma();
  await db.dismissedAnnouncement.upsert({
    where: { userId_announcementId: { userId: req.user.id, announcementId: req.params.id } },
    update: {},
    create: { userId: req.user.id, announcementId: req.params.id },
  });
  res.json({ success: true });
});

// Webhooks CRUD
const webhookSchema = z.object({
  url: z.string().url().max(300),
  events: z.array(z.string()).min(1).max(20),
});

router.get('/webhooks/list', async (req, res) => {
  const db = getPrisma();
  const webhooks = await db.webhook.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
    include: { deliveries: { orderBy: { deliveredAt: 'desc' }, take: 5 } },
  });
  res.json({
    webhooks: webhooks.map(w => ({
      id: w.id,
      url: w.url,
      events: w.events,
      isActive: w.isActive,
      createdAt: w.createdAt,
      deliveries: w.deliveries,
    })),
  });
});

router.post('/webhooks', async (req, res) => {
  const parsed = webhookSchema.safeParse(req.body);
  if (!parsed.success || !isSafeExternalUrl(parsed.data.url)) {
    return res.status(400).json(buildErrorPayload('Please provide a valid public HTTP/HTTPS webhook URL and at least one event'));
  }
  const signingSecret = `whsec_${crypto.randomBytes(20).toString('hex')}`;
  const db = getPrisma();
  const created = await db.webhook.create({
    data: {
      userId: req.user.id,
      url: parsed.data.url,
      secretEncrypted: encryptSecret(signingSecret),
      events: parsed.data.events,
    },
  });
  res.status(201).json({
    webhook: { id: created.id, url: created.url, events: created.events, isActive: created.isActive },
    signingSecret,
    warning: 'Save this signing secret now. It will not be shown again.',
  });
});

router.post('/webhooks/:id/test', async (req, res) => {
  const db = getPrisma();
  const hook = await db.webhook.findFirst({ where: { id: req.params.id, userId: req.user.id } });
  if (!hook) return res.status(404).json(buildErrorPayload('Webhook not found'));
  await dispatchWebhooks(req.user.id, hook.events[0] || 'test.ping', { test: true, message: 'MHT HOSTER PRO test webhook delivery' });
  const last = await db.webhookDelivery.findFirst({
    where: { webhookId: hook.id },
    orderBy: { deliveredAt: 'desc' },
  });
  res.json({ delivery: last });
});

router.delete('/webhooks/:id', async (req, res) => {
  const db = getPrisma();
  await db.webhook.deleteMany({ where: { id: req.params.id, userId: req.user.id } });
  res.json({ success: true });
});

module.exports = { router, createNotification, dispatchWebhooks };
