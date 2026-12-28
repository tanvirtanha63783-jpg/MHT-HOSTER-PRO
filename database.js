'use strict';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

// Safe BigInt JSON serialization across Express responses
if (!BigInt.prototype.toJSON) {
  BigInt.prototype.toJSON = function () {
    return Number(this);
  };
}

const DATA_ROOT = path.resolve(process.env.DATA_ROOT || path.join(__dirname, 'mht_data'));
const DIRS = {
  root: DATA_ROOT,
  sites: path.join(DATA_ROOT, 'sites'),
  bots: path.join(DATA_ROOT, 'bots'),
  apks: path.join(DATA_ROOT, 'apks'),
  backups: path.join(DATA_ROOT, 'backups'),
  uploads: path.join(DATA_ROOT, 'uploads'),
  avatars: path.join(DATA_ROOT, 'avatars'),
};

function ensureStorageDirs() {
  for (const dir of Object.values(DIRS)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

let prisma;

function getPrisma() {
  if (!prisma) {
    prisma = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }
  return prisma;
}

async function checkDatabaseHealth() {
  const db = getPrisma();
  const start = Date.now();
  try {
    await db.$queryRaw`SELECT 1`;
    return { healthy: true, latencyMs: Date.now() - start };
  } catch (err) {
    return { healthy: false, latencyMs: Date.now() - start, error: err.message };
  }
}

async function writeAuditLog({ userId = null, action, entityType = null, entityId = null, ipAddress = null, metadata = null }) {
  try {
    const db = getPrisma();
    await db.auditLog.create({
      data: { userId, action, entityType, entityId, ipAddress, metadata },
    });
  } catch (err) {
    console.error('[AUDIT_LOG_ERROR]', err.message);
  }
}

async function getSystemSetting(key, fallback = null) {
  try {
    const db = getPrisma();
    const row = await db.systemSetting.findUnique({ where: { key } });
    return row ? row.valueJson : fallback;
  } catch {
    return fallback;
  }
}

async function setSystemSetting(key, valueJson) {
  const db = getPrisma();
  return db.systemSetting.upsert({
    where: { key },
    update: { valueJson },
    create: { key, valueJson },
  });
}

async function bootstrapAdminAccount() {
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  if (!adminEmail || !adminPassword || adminPassword.length < 8) return;

  const db = getPrisma();
  try {
    const existing = await db.user.findUnique({ where: { email: adminEmail } });
    if (existing) {
      if (existing.role !== 'ADMIN') {
        await db.user.update({ where: { id: existing.id }, data: { role: 'ADMIN' } });
      }
      return;
    }
    const passwordHash = await bcrypt.hash(adminPassword, 12);
    const admin = await db.user.create({
      data: {
        email: adminEmail,
        username: 'admin',
        fullName: 'Platform Administrator',
        passwordHash,
        role: 'ADMIN',
        emailVerified: true,
      },
    });
    await db.subscription.create({
      data: {
        userId: admin.id,
        plan: 'BUSINESS',
        websiteLimit: 100,
        botLimit: 50,
        apkBuildLimit: 500,
        storageLimitMb: 10240,
        buildMinutesMax: 1000,
        priceUsd: 0,
      },
    });
    console.log(`[BOOTSTRAP] Admin account created for ${adminEmail}`);
  } catch (err) {
    console.error('[BOOTSTRAP_ERROR]', err.message);
  }
}

async function disconnectDatabase() {
  if (prisma) {
    await prisma.$disconnect();
    prisma = null;
  }
}

module.exports = {
  DIRS,
  ensureStorageDirs,
  getPrisma,
  checkDatabaseHealth,
  writeAuditLog,
  getSystemSetting,
  setSystemSetting,
  bootstrapAdminAccount,
  disconnectDatabase,
};
