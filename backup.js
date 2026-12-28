'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { DIRS, getPrisma, writeAuditLog } = require('./database');
const { requireAuth } = require('./auth');
const { encryptSecret, decryptSecret, extractZipSafely, buildErrorPayload } = require('./security');

const router = express.Router();
router.use(requireAuth);

function getProjectDir(project) {
  if (project.type === 'WEBSITE') return path.join(DIRS.sites, project.slug);
  if (project.type === 'TELEGRAM_BOT') return path.join(DIRS.bots, project.slug);
  return path.join(DIRS.apks, project.slug);
}

router.get('/', async (req, res) => {
  const db = getPrisma();
  const backups = await db.backup.findMany({
    where: { userId: req.user.id },
    include: { project: { select: { name: true, slug: true, type: true } } },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ backups });
});

router.post('/:projectId', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id },
  });
  if (!project) return res.status(404).json(buildErrorPayload('Project not found'));

  const srcDir = getProjectDir(project);
  if (!fs.existsSync(srcDir)) return res.status(400).json(buildErrorPayload('Project directory has no files to back up'));

  try {
    const zip = new AdmZip();
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['.venv', '__pycache__', '.env'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else {
          // Never pack plaintext secrets/keystores into backups
          if (entry.name.endsWith('.jks') || entry.name.endsWith('.keystore')) continue;
          const relDir = path.relative(srcDir, dir).replace(/\\/g, '/');
          zip.addLocalFile(full, relDir === '.' ? '' : relDir);
        }
      }
    };
    walk(srcDir);

    const rawBuf = zip.toBuffer();
    const encryptedPayload = encryptSecret(rawBuf.toString('base64'));
    const backupFile = path.join(DIRS.backups, `${project.slug}-${crypto.randomBytes(4).toString('hex')}.mhtbak`);
    fs.mkdirSync(DIRS.backups, { recursive: true });
    fs.writeFileSync(backupFile, encryptedPayload, 'utf8');

    const stat = fs.statSync(backupFile);
    const label = String(req.body.label || `Backup ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`).slice(0, 80);

    const backup = await db.backup.create({
      data: {
        userId: req.user.id,
        projectId: project.id,
        type: project.type,
        label,
        filePath: backupFile,
        sizeBytes: BigInt(stat.size),
        isEncrypted: true,
      },
    });
    await writeAuditLog({ userId: req.user.id, action: 'BACKUP_CREATED', entityId: backup.id, ipAddress: req.ip });
    res.status(201).json({ backup });
  } catch (err) {
    res.status(500).json(buildErrorPayload('Failed to create encrypted backup', err.message));
  }
});

router.get('/:id/download', async (req, res) => {
  const db = getPrisma();
  const backup = await db.backup.findFirst({
    where: { id: req.params.id, userId: req.user.id },
    include: { project: true },
  });
  if (!backup || !fs.existsSync(backup.filePath)) {
    return res.status(404).json(buildErrorPayload('Backup file not found'));
  }
  try {
    const encrypted = fs.readFileSync(backup.filePath, 'utf8');
    const b64 = decryptSecret(encrypted);
    const zipBuf = Buffer.from(b64, 'base64');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${backup.project.slug}-backup.zip"`);
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json(buildErrorPayload('Failed to decrypt backup archive', err.message));
  }
});

router.post('/:id/restore', async (req, res) => {
  const db = getPrisma();
  const backup = await db.backup.findFirst({
    where: { id: req.params.id, userId: req.user.id },
    include: { project: true },
  });
  if (!backup || !fs.existsSync(backup.filePath)) {
    return res.status(404).json(buildErrorPayload('Backup not found'));
  }
  const tmpZip = path.join(DIRS.uploads, `restore-${Date.now()}.zip`);
  try {
    const encrypted = fs.readFileSync(backup.filePath, 'utf8');
    const zipBuf = Buffer.from(decryptSecret(encrypted), 'base64');
    fs.writeFileSync(tmpZip, zipBuf);

    const destDir = getProjectDir(backup.project);
    extractZipSafely(tmpZip, destDir);
    fs.unlinkSync(tmpZip);

    await writeAuditLog({ userId: req.user.id, action: 'BACKUP_RESTORED', entityId: backup.id, ipAddress: req.ip });
    res.json({ success: true, message: 'Project restored from encrypted backup.' });
  } catch (err) {
    if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
    res.status(500).json(buildErrorPayload('Restore failed', err.message));
  }
});

router.delete('/:id', async (req, res) => {
  const db = getPrisma();
  const backup = await db.backup.findFirst({ where: { id: req.params.id, userId: req.user.id } });
  if (!backup) return res.status(404).json(buildErrorPayload('Backup not found'));
  if (fs.existsSync(backup.filePath)) fs.unlinkSync(backup.filePath);
  await db.backup.delete({ where: { id: backup.id } });
  res.json({ success: true });
});

module.exports = { router };
