'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const multer = require('multer');
const { DIRS, getPrisma } = require('./database');
const { requireAuth } = require('./auth');
const {
  safeResolve,
  sanitizeFilename,
  extractZipSafely,
  getDirSizeBytes,
  buildErrorPayload,
} = require('./security');

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, DIRS.uploads),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${sanitizeFilename(file.originalname)}`),
  }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024 },
});

function getProjectDir(project) {
  if (project.type === 'WEBSITE') return path.join(DIRS.sites, project.slug);
  if (project.type === 'TELEGRAM_BOT') return path.join(DIRS.bots, project.slug);
  if (project.type === 'ANDROID_APK') return path.join(DIRS.apks, project.slug);
  throw new Error('Unknown project type');
}

async function resolveAuthorizedProject(req, res) {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id },
  });
  if (!project) {
    res.status(404).json(buildErrorPayload('Project not found or access denied'));
    return null;
  }
  const dir = getProjectDir(project);
  fs.mkdirSync(dir, { recursive: true });
  return { project, dir };
}

router.get('/:projectId/list', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  const subPath = String(req.query.path || '');
  const search = String(req.query.search || '').trim().toLowerCase();

  try {
    const targetDir = safeResolve(ctx.dir, subPath);
    if (!fs.existsSync(targetDir)) return res.json({ items: [], currentPath: subPath });

    const entries = fs.readdirSync(targetDir, { withFileTypes: true });
    let items = entries
      .filter(e => e.name !== '.venv' && e.name !== '__pycache__')
      .map(e => {
        const full = path.join(targetDir, e.name);
        const stat = fs.statSync(full);
        const rel = path.relative(ctx.dir, full).replace(/\\/g, '/');
        return {
          name: e.name,
          path: rel,
          isDirectory: e.isDirectory(),
          size: e.isDirectory() ? 0 : stat.size,
          extension: e.isDirectory() ? 'DIR' : (path.extname(e.name).replace('.', '').toUpperCase() || 'FILE'),
          modifiedAt: stat.mtime,
        };
      });

    if (search) {
      items = items.filter(i => i.name.toLowerCase().includes(search));
    }
    items.sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));
    res.json({ items, currentPath: subPath, projectName: ctx.project.name });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Unable to list directory', err.message));
  }
});

router.get('/:projectId/read', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const target = safeResolve(ctx.dir, String(req.query.path || ''));
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      return res.status(404).json(buildErrorPayload('File not found'));
    }
    const stat = fs.statSync(target);
    if (stat.size > 2 * 1024 * 1024) {
      return res.status(400).json(buildErrorPayload('File is too large for inline editor (max 2 MB)'));
    }
    const content = fs.readFileSync(target, 'utf8');
    res.json({ path: req.query.path, content, size: stat.size });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Failed to read file', err.message));
  }
});

router.put('/:projectId/save', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const relPath = String(req.body.path || '').trim();
    if (!relPath) return res.status(400).json(buildErrorPayload('File path is required'));
    const target = safeResolve(ctx.dir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(req.body.content ?? ''), 'utf8');
    const sizeBytes = getDirSizeBytes(ctx.dir);
    await getPrisma().project.update({ where: { id: ctx.project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    res.json({ success: true, path: relPath, storageBytes: sizeBytes });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Failed to save file', err.message));
  }
});

router.post('/:projectId/create', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const relPath = String(req.body.path || '').trim();
    const isDirectory = Boolean(req.body.isDirectory);
    if (!relPath) return res.status(400).json(buildErrorPayload('Name/path is required'));
    const target = safeResolve(ctx.dir, relPath);
    if (isDirectory) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(req.body.content || ''), 'utf8');
    }
    res.status(201).json({ success: true, path: relPath });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Failed to create item', err.message));
  }
});

router.post('/:projectId/rename', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const oldTarget = safeResolve(ctx.dir, String(req.body.oldPath || ''));
    const newTarget = safeResolve(ctx.dir, String(req.body.newPath || ''));
    if (!fs.existsSync(oldTarget)) return res.status(404).json(buildErrorPayload('Source item not found'));
    fs.renameSync(oldTarget, newTarget);
    res.json({ success: true });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Failed to rename item', err.message));
  }
});

router.post('/:projectId/upload', upload.array('files', 40), async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  const subPath = String(req.body.path || '');
  try {
    const destDir = safeResolve(ctx.dir, subPath);
    fs.mkdirSync(destDir, { recursive: true });
    const uploaded = [];
    for (const file of req.files || []) {
      const target = safeResolve(destDir, sanitizeFilename(file.originalname));
      fs.renameSync(file.path, target);
      uploaded.push(path.relative(ctx.dir, target).replace(/\\/g, '/'));
    }
    const sizeBytes = getDirSizeBytes(ctx.dir);
    await getPrisma().project.update({ where: { id: ctx.project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    res.json({ uploaded, storageBytes: sizeBytes });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Upload failed', err.message));
  }
});

router.get('/:projectId/download', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const target = safeResolve(ctx.dir, String(req.query.path || ''));
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      return res.status(404).json(buildErrorPayload('File not found'));
    }
    res.download(target, path.basename(target));
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Download failed', err.message));
  }
});

router.get('/:projectId/preview', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const target = safeResolve(ctx.dir, String(req.query.path || ''));
    const ext = path.extname(target).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) {
      return res.status(400).json(buildErrorPayload('Preview only supported for image files'));
    }
    if (!fs.existsSync(target)) return res.status(404).end();
    res.sendFile(target);
  } catch (err) {
    res.status(err.status || 400).end();
  }
});

router.post('/:projectId/zip', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const relTarget = String(req.body.path || '');
    const src = safeResolve(ctx.dir, relTarget);
    const zipName = sanitizeFilename(req.body.zipName || `${ctx.project.slug}.zip`);
    const outZip = safeResolve(ctx.dir, zipName.endsWith('.zip') ? zipName : `${zipName}.zip`);
    const zip = new AdmZip();
    if (fs.statSync(src).isDirectory()) {
      zip.addLocalFolder(src);
    } else {
      zip.addLocalFile(src);
    }
    zip.writeZip(outZip);
    res.json({ success: true, zipPath: path.relative(ctx.dir, outZip).replace(/\\/g, '/') });
  } catch (err) {
    res.status(400).json(buildErrorPayload('ZIP creation failed', err.message));
  }
});

router.post('/:projectId/extract', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const zipPath = safeResolve(ctx.dir, String(req.body.path || ''));
    const destDir = safeResolve(ctx.dir, String(req.body.dest || ''));
    const result = extractZipSafely(zipPath, destDir);
    const sizeBytes = getDirSizeBytes(ctx.dir);
    await getPrisma().project.update({ where: { id: ctx.project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    res.json({ success: true, extracted: result.count, storageBytes: sizeBytes });
  } catch (err) {
    res.status(400).json(buildErrorPayload('ZIP extraction failed', err.message));
  }
});

router.delete('/:projectId/item', async (req, res) => {
  const ctx = await resolveAuthorizedProject(req, res);
  if (!ctx) return;
  try {
    const rel = String(req.query.path || req.body?.path || '');
    if (!rel) return res.status(400).json(buildErrorPayload('Item path is required'));
    const target = safeResolve(ctx.dir, rel);
    if (target === path.resolve(ctx.dir)) {
      return res.status(400).json(buildErrorPayload('Cannot delete project root directory'));
    }
    if (!fs.existsSync(target)) return res.status(404).json(buildErrorPayload('Item not found'));
    fs.rmSync(target, { recursive: true, force: true });
    const sizeBytes = getDirSizeBytes(ctx.dir);
    await getPrisma().project.update({ where: { id: ctx.project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    res.json({ success: true, storageBytes: sizeBytes });
  } catch (err) {
    res.status(err.status || 400).json(buildErrorPayload('Delete failed', err.message));
  }
});

module.exports = { router };
