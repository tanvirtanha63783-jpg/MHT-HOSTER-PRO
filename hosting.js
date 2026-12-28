'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const tls = require('tls');
const multer = require('multer');
const { z } = require('zod');
const { DIRS, getPrisma, writeAuditLog } = require('./database');
const { requireAuth } = require('./auth');
const { getUserSubscription } = require('./billing');
const {
  safeResolve,
  sanitizeFilename,
  sanitizeSlug,
  extractZipSafely,
  getDirSizeBytes,
  buildErrorPayload,
} = require('./security');
const { executeWebsiteDeployment, renderApiRequest, addSseClient } = require('./deployment');

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, DIRS.uploads),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${sanitizeFilename(file.originalname)}`),
  }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024 },
});

const WEBSITE_TEMPLATES = [
  {
    id: 'html-starter',
    name: 'HTML Starter',
    framework: 'static',
    description: 'Clean responsive HTML5 + CSS3 starter page.',
    files: {
      'index.html': '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>My MHT Site</title><link rel="stylesheet" href="style.css"></head><body><main class="card"><h1>Hosted on MHT HOSTER PRO</h1><p>Edit index.html in the File Manager to customize your site.</p></main></body></html>',
      'style.css': 'body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0b1120;color:#f8fafc}.card{padding:2.5rem;border-radius:1rem;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);max-width:520px;text-align:center}',
    },
  },
  {
    id: 'portfolio',
    name: 'Developer Portfolio',
    framework: 'static',
    description: 'Modern dark portfolio landing page with project grid.',
    files: {
      'index.html': '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Portfolio</title><style>body{font-family:system-ui,sans-serif;background:#060913;color:#e2e8f0;margin:0;padding:3rem 1.5rem}.wrap{max-width:900px;margin:auto}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1rem;margin-top:2rem}.card{padding:1.5rem;border-radius:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1)}</style></head><body><div class="wrap"><h1>Your Name</h1><p>Full-Stack Developer & Designer</p><div class="grid"><div class="card"><h3>Project Alpha</h3><p>Replace with your project summary.</p></div><div class="card"><h3>Project Beta</h3><p>Replace with your project summary.</p></div></div></div></body></html>',
    },
  },
  {
    id: 'business',
    name: 'Business Website',
    framework: 'static',
    description: 'Corporate landing page with hero, services, and contact section.',
    files: {
      'index.html': '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Business Site</title><style>body{font-family:system-ui,sans-serif;margin:0;background:#0f172a;color:#f1f5f9}header,section{padding:3rem 1.5rem;max-width:1000px;margin:auto}h1{font-size:2.4rem}</style></head><body><header><h1>Your Company</h1><p>Reliable digital solutions built for scale.</p></header><section><h2>Services</h2><p>Web Development, Cloud Hosting, Automation.</p></section></body></html>',
    },
  },
  {
    id: 'landing',
    name: 'Product Landing Page',
    framework: 'static',
    description: 'High-contrast product launch template.',
    files: {
      'index.html': '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Launch Page</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#020617,#1e1b4b);color:#fff;font-family:system-ui,sans-serif;text-align:center}a{display:inline-block;margin-top:1rem;padding:.75rem 1.5rem;border-radius:999px;background:#38bdf8;color:#020617;font-weight:600;text-decoration:none}</style></head><body><div><h1>Launch Something Great</h1><p>Fast static hosting powered by MHT HOSTER PRO.</p><a href="#contact">Get Started</a></div></body></html>',
    },
  },
  {
    id: 'blog',
    name: 'Minimal Blog',
    framework: 'static',
    description: 'Clean article layout ready for custom posts.',
    files: {
      'index.html': '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>My Blog</title><style>body{font-family:Georgia,serif;background:#fafafa;color:#111;margin:0;padding:2rem}article{max-width:680px;margin:2rem auto}</style></head><body><article><h1>First Article</h1><p>Publish essays and tutorials directly from the built-in editor.</p></article></body></html>',
    },
  },
  {
    id: 'node-starter',
    name: 'Node.js Express Starter',
    framework: 'node',
    description: 'Minimal Node.js HTTP server starter for Render deployment.',
    files: {
      'index.js': "const http = require('http');\nconst port = process.env.PORT || 3000;\nhttp.createServer((req, res) => { res.writeHead(200, {'Content-Type':'text/plain'}); res.end('Hello from MHT HOSTER PRO Node.js starter'); }).listen(port, () => console.log('Running on', port));\n",
      'package.json': JSON.stringify({ name: 'mht-node-starter', version: '1.0.0', scripts: { start: 'node index.js' } }, null, 2),
    },
  },
  {
    id: 'php-starter',
    name: 'PHP Starter',
    framework: 'php',
    description: 'Starter index.php file for PHP-capable hosting environments.',
    files: {
      'index.php': "<?php\nheader('Content-Type: text/html; charset=utf-8');\necho '<h1>MHT HOSTER PRO PHP Starter</h1>';\n",
    },
  },
];

const createSiteSchema = z.object({
  name: z.string().min(2).max(64),
  desiredName: z.string().max(48).optional(),
  description: z.string().max(300).optional(),
  provider: z.enum(['LOCAL_STATIC', 'RENDER', 'CLAUDEHOSTER']).default('LOCAL_STATIC'),
  framework: z.enum(['static', 'node', 'php']).default('static'),
  templateId: z.string().optional(),
});

router.get('/templates', (_req, res) => {
  res.json({
    templates: WEBSITE_TEMPLATES.map(t => ({
      id: t.id,
      name: t.name,
      framework: t.framework,
      description: t.description,
    })),
  });
});

router.get('/', async (req, res) => {
  const db = getPrisma();
  const projects = await db.project.findMany({
    where: { userId: req.user.id, type: 'WEBSITE' },
    include: {
      website: true,
      domains: true,
      deployments: { orderBy: { startedAt: 'desc' }, take: 5 },
    },
    orderBy: { updatedAt: 'desc' },
  });
  res.json({ websites: projects });
});

router.post('/', async (req, res) => {
  const parsed = createSiteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Invalid website project details', parsed.error.issues.map(i => i.message).join('; ')));
  }

  const db = getPrisma();
  const sub = await getUserSubscription(req.user.id);
  const currentCount = await db.project.count({ where: { userId: req.user.id, type: 'WEBSITE' } });
  if (currentCount >= sub.websiteLimit) {
    return res.status(403).json(buildErrorPayload(`Website limit reached (${sub.websiteLimit}) for your ${sub.plan} plan.`));
  }

  const baseSlug = sanitizeSlug(parsed.data.desiredName || parsed.data.name);
  const slug = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;

  const project = await db.project.create({
    data: {
      userId: req.user.id,
      name: parsed.data.name.trim(),
      slug,
      description: parsed.data.description || null,
      type: 'WEBSITE',
      status: 'STOPPED',
      website: {
        create: {
          provider: parsed.data.provider,
          framework: parsed.data.framework,
          desiredName: parsed.data.desiredName ? sanitizeSlug(parsed.data.desiredName) : slug,
          status: 'STOPPED',
        },
      },
    },
    include: { website: true, domains: true },
  });

  const siteDir = path.join(DIRS.sites, slug);
  fs.mkdirSync(siteDir, { recursive: true });

  if (parsed.data.templateId) {
    const tpl = WEBSITE_TEMPLATES.find(t => t.id === parsed.data.templateId);
    if (tpl) {
      for (const [filename, content] of Object.entries(tpl.files)) {
        fs.writeFileSync(safeResolve(siteDir, filename), content, 'utf8');
      }
      const sizeBytes = getDirSizeBytes(siteDir);
      await db.project.update({ where: { id: project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    }
  }

  await writeAuditLog({
    userId: req.user.id,
    action: 'WEBSITE_CREATED',
    entityType: 'project',
    entityId: project.id,
    ipAddress: req.ip,
  });
  res.status(201).json({ website: project });
});

router.post('/:projectId/upload', upload.array('files', 50), async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' },
    include: { website: true },
  });
  if (!project) return res.status(404).json(buildErrorPayload('Website project not found'));
  if (!req.files || req.files.length === 0) {
    return res.status(400).json(buildErrorPayload('No files uploaded'));
  }

  const siteDir = path.join(DIRS.sites, project.slug);
  fs.mkdirSync(siteDir, { recursive: true });
  const results = [];

  try {
    for (const file of req.files) {
      const ext = path.extname(file.originalname).toLowerCase();
      if (ext === '.zip') {
        const extracted = extractZipSafely(file.path, siteDir, { maxFiles: 400, maxTotalBytes: 80 * 1024 * 1024 });
        results.push({ file: file.originalname, type: 'zip_extracted', count: extracted.count });
        fs.unlinkSync(file.path);
      } else {
        const safeName = sanitizeFilename(file.originalname);
        const dest = safeResolve(siteDir, safeName);
        fs.renameSync(file.path, dest);
        results.push({ file: safeName, type: 'file', size: file.size });
      }
    }
    const sizeBytes = getDirSizeBytes(siteDir);
    await db.project.update({ where: { id: project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    res.json({ uploaded: results, storageBytes: sizeBytes });
  } catch (err) {
    for (const file of req.files) {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
    }
    res.status(400).json(buildErrorPayload('Upload failed', err.message));
  }
});

router.post('/:projectId/deploy', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' },
    include: { website: true },
  });
  if (!project || !project.website) return res.status(404).json(buildErrorPayload('Website project not found'));

  const result = await executeWebsiteDeployment({
    project,
    website: project.website,
    userId: req.user.id,
    renderApiKey: req.body?.renderApiKey || null,
    repoUrl: req.body?.repoUrl || null,
  });

  if (result.status === 'FAILED') {
    return res.status(400).json(result);
  }
  res.json(result);
});

router.get('/jobs/:jobId/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  addSseClient(`deploy:${req.params.jobId}`, res);
});

router.post('/:projectId/stop', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' },
    include: { website: true },
  });
  if (!project || !project.website) return res.status(404).json(buildErrorPayload('Website not found'));

  await db.website.update({ where: { id: project.website.id }, data: { status: 'STOPPED' } });
  await db.project.update({ where: { id: project.id }, data: { status: 'STOPPED' } });
  res.json({ success: true, status: 'STOPPED' });
});

router.post('/:projectId/restart', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' },
    include: { website: true },
  });
  if (!project || !project.website) return res.status(404).json(buildErrorPayload('Website not found'));

  if (project.website.provider === 'RENDER' && project.website.providerServiceId) {
    try {
      const apiKey = req.body?.renderApiKey || process.env.RENDER_API_KEY || '';
      await renderApiRequest(apiKey, 'POST', `/services/${encodeURIComponent(project.website.providerServiceId)}/restart`);
    } catch (err) {
      return res.status(400).json(buildErrorPayload('Render restart failed', err.message));
    }
  }

  await db.website.update({ where: { id: project.website.id }, data: { status: 'RUNNING', lastRestartAt: new Date() } });
  await db.project.update({ where: { id: project.id }, data: { status: 'RUNNING' } });
  res.json({ success: true, status: 'RUNNING' });
});

router.delete('/:projectId', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' },
    include: { website: true },
  });
  if (!project) return res.status(404).json(buildErrorPayload('Website not found'));

  if (project.website?.provider === 'RENDER' && project.website.providerServiceId && process.env.RENDER_API_KEY) {
    try {
      await renderApiRequest(process.env.RENDER_API_KEY, 'DELETE', `/services/${encodeURIComponent(project.website.providerServiceId)}`);
    } catch {
      // log silently and continue deleting local record
    }
  }

  const siteDir = path.join(DIRS.sites, project.slug);
  if (fs.existsSync(siteDir)) {
    fs.rmSync(siteDir, { recursive: true, force: true });
  }
  await db.project.delete({ where: { id: project.id } });
  await writeAuditLog({ userId: req.user.id, action: 'WEBSITE_DELETED', entityId: project.id, ipAddress: req.ip });
  res.json({ success: true });
});

// Custom Domain Management
router.post('/:projectId/domains', async (req, res) => {
  const hostname = String(req.body.hostname || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(hostname)) {
    return res.status(400).json(buildErrorPayload('Please enter a valid domain name (e.g. app.example.com)'));
  }
  const db = getPrisma();
  const project = await db.project.findFirst({ where: { id: req.params.projectId, userId: req.user.id, type: 'WEBSITE' } });
  if (!project) return res.status(404).json(buildErrorPayload('Website project not found'));

  const existing = await db.domain.findUnique({ where: { hostname } });
  if (existing) return res.status(409).json(buildErrorPayload('Domain is already registered'));

  const verificationToken = `mht-verify=${crypto.randomBytes(12).toString('hex')}`;
  const cnameTarget = process.env.RENDER_BASE_DOMAIN
    ? `${project.slug}.${process.env.RENDER_BASE_DOMAIN}`
    : (process.env.APP_URL ? new URL(process.env.APP_URL).hostname : 'cname.your-host.com');

  const domain = await db.domain.create({
    data: {
      projectId: project.id,
      hostname,
      verificationToken,
      cnameTarget,
      status: 'PENDING_VERIFICATION',
      sslStatus: 'pending',
    },
  });
  res.status(201).json({
    domain,
    instructions: {
      txtRecord: { host: `_mht-verify.${hostname}`, value: verificationToken },
      cnameRecord: { host: hostname, value: cnameTarget },
    },
  });
});

router.post('/domains/:domainId/verify', async (req, res) => {
  const db = getPrisma();
  const domain = await db.domain.findFirst({
    where: { id: req.params.domainId, project: { userId: req.user.id } },
  });
  if (!domain) return res.status(404).json(buildErrorPayload('Domain not found'));

  let txtVerified = false;
  let cnameMatched = false;
  let aResolved = false;
  let sslStatus = 'pending';
  let sslExpiresAt = null;
  let lastError = null;

  try {
    const txtRecords = await dns.resolveTxt(`_mht-verify.${domain.hostname}`);
    const flat = txtRecords.map(r => r.join(''));
    txtVerified = flat.some(v => v.includes(domain.verificationToken));
  } catch (err) {
    lastError = `TXT lookup: ${err.code || err.message}`;
  }

  try {
    const cnames = await dns.resolveCname(domain.hostname);
    if (domain.cnameTarget && cnames.some(c => c.toLowerCase().includes(domain.cnameTarget.toLowerCase()))) {
      cnameMatched = true;
    }
  } catch {
    // try A record fallback
    try {
      const addrs = await dns.resolve4(domain.hostname);
      aResolved = addrs.length > 0;
    } catch {
      // no A record yet
    }
  }

  // Real TLS check only if DNS resolves
  if (cnameMatched || aResolved) {
    await new Promise(resolve => {
      const socket = tls.connect(
        { host: domain.hostname, port: 443, servername: domain.hostname, timeout: 4000, rejectUnauthorized: false },
        () => {
          const cert = socket.getPeerCertificate();
          if (cert && cert.valid_to) {
            sslStatus = socket.authorized ? 'active' : 'unverified_cert';
            sslExpiresAt = new Date(cert.valid_to);
          }
          socket.end();
          resolve();
        }
      );
      socket.on('error', () => resolve());
      socket.on('timeout', () => { socket.destroy(); resolve(); });
    });
  }

  const newStatus = txtVerified && (cnameMatched || aResolved)
    ? 'CONNECTED'
    : txtVerified
      ? 'VERIFIED'
      : 'PENDING_VERIFICATION';

  const updated = await db.domain.update({
    where: { id: domain.id },
    data: {
      status: newStatus,
      sslStatus,
      sslExpiresAt,
      lastCheckedAt: new Date(),
      verifiedAt: txtVerified ? new Date() : domain.verifiedAt,
      lastError: newStatus === 'CONNECTED' ? null : (lastError || 'DNS propagation incomplete'),
    },
  });

  res.json({
    domain: updated,
    checks: { txtVerified, cnameMatched, aResolved, sslStatus },
  });
});

router.delete('/domains/:domainId', async (req, res) => {
  const db = getPrisma();
  const domain = await db.domain.findFirst({
    where: { id: req.params.domainId, project: { userId: req.user.id } },
  });
  if (!domain) return res.status(404).json(buildErrorPayload('Domain not found'));
  await db.domain.delete({ where: { id: domain.id } });
  res.json({ success: true });
});

module.exports = { router, WEBSITE_TEMPLATES };
