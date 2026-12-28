'use strict';

const express = require('express');
const { getPrisma } = require('./database');
const { requireAuth } = require('./auth');
const { buildErrorPayload } = require('./security');

const router = express.Router();
router.use(requireAuth);

const PLANS = [
  {
    id: 'FREE',
    name: 'Free',
    priceUsd: 0,
    websiteLimit: 3,
    botLimit: 2,
    apkBuildLimit: 10,
    storageLimitMb: 500,
    buildMinutesMax: 60,
    features: ['Static Website Hosting', '2 Python Telegram Bots', '10 Monthly APK Builds', '500 MB Storage'],
  },
  {
    id: 'STARTER',
    name: 'Starter',
    priceUsd: 9,
    websiteLimit: 10,
    botLimit: 5,
    apkBuildLimit: 50,
    storageLimitMb: 2048,
    buildMinutesMax: 240,
    features: ['10 Websites + Custom Domains', '5 Persistent Bots', '50 APK Builds', '2 GB Storage'],
  },
  {
    id: 'PRO',
    name: 'Pro',
    priceUsd: 24,
    websiteLimit: 30,
    botLimit: 15,
    apkBuildLimit: 200,
    storageLimitMb: 10240,
    buildMinutesMax: 1000,
    features: ['30 Websites + SSL Monitoring', '15 24/7 Workers', '200 APK Builds', '10 GB Encrypted Backups'],
  },
  {
    id: 'BUSINESS',
    name: 'Business',
    priceUsd: 59,
    websiteLimit: 100,
    botLimit: 50,
    apkBuildLimit: 500,
    storageLimitMb: 51200,
    buildMinutesMax: 3000,
    features: ['100 Websites & Priority Support', '50 Dedicated Bots', '500 APK Builds', '50 GB Storage'],
  },
];

function isPaymentProviderConfigured() {
  return Boolean(process.env.PAYMENT_PROVIDER && process.env.STRIPE_SECRET_KEY);
}

async function getUserSubscription(userId) {
  const db = getPrisma();
  let sub = await db.subscription.findFirst({
    where: { userId, status: 'active' },
    orderBy: { createdAt: 'desc' },
  });
  if (!sub) {
    sub = await db.subscription.create({
      data: { userId, plan: 'FREE' },
    });
  }
  return sub;
}

router.get('/plans', (_req, res) => {
  res.json({
    plans: PLANS,
    paymentsEnabled: isPaymentProviderConfigured(),
    notice: isPaymentProviderConfigured()
      ? null
      : 'Online payments are disabled until a real payment provider (e.g. Stripe) is configured on the server.',
  });
});

router.get('/subscription', async (req, res) => {
  const db = getPrisma();
  const sub = await getUserSubscription(req.user.id);
  const [websites, bots, apkBuilds] = await Promise.all([
    db.project.count({ where: { userId: req.user.id, type: 'WEBSITE' } }),
    db.project.count({ where: { userId: req.user.id, type: 'TELEGRAM_BOT' } }),
    db.buildJob.count({ where: { userId: req.user.id } }),
  ]);

  res.json({
    subscription: sub,
    usage: {
      websites,
      bots,
      apkBuilds,
      storageUsedBytes: Number(req.user.storageUsedBytes || 0),
      buildMinutesUsed: req.user.buildMinutesUsed || 0,
    },
    paymentsEnabled: isPaymentProviderConfigured(),
  });
});

router.get('/history', async (req, res) => {
  const db = getPrisma();
  const records = await db.subscription.findMany({
    where: { userId: req.user.id },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ history: records });
});

router.post('/change-plan', async (req, res) => {
  const targetPlan = PLANS.find(p => p.id === String(req.body.plan || '').toUpperCase());
  if (!targetPlan) {
    return res.status(400).json(buildErrorPayload('Invalid subscription plan selected'));
  }
  // Never simulate paid plan checkout!
  if (targetPlan.priceUsd > 0 && !isPaymentProviderConfigured()) {
    return res.status(503).json(
      buildErrorPayload(
        'Payment provider is not configured on this server. Paid upgrades cannot be processed without real payment credentials.',
        'PAYMENT_PROVIDER_NOT_CONFIGURED'
      )
    );
  }
  if (targetPlan.priceUsd > 0 && isPaymentProviderConfigured()) {
    return res.status(501).json(
      buildErrorPayload(
        'Real checkout session creation requires your configured payment provider webhook endpoint.',
        'CHECKOUT_INTEGRATION_REQUIRED'
      )
    );
  }

  const db = getPrisma();
  await db.subscription.updateMany({
    where: { userId: req.user.id, status: 'active' },
    data: { status: 'canceled' },
  });
  const sub = await db.subscription.create({
    data: {
      userId: req.user.id,
      plan: targetPlan.id,
      status: 'active',
      websiteLimit: targetPlan.websiteLimit,
      botLimit: targetPlan.botLimit,
      apkBuildLimit: targetPlan.apkBuildLimit,
      storageLimitMb: targetPlan.storageLimitMb,
      buildMinutesMax: targetPlan.buildMinutesMax,
      priceUsd: targetPlan.priceUsd,
    },
  });
  res.json({ subscription: sub, message: 'Switched to Free plan.' });
});

module.exports = { router, PLANS, getUserSubscription };
