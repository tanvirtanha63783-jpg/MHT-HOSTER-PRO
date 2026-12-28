'use strict';

require('dotenv').config();

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { WebSocketServer } = require('ws');

const { DIRS, ensureStorageDirs, checkDatabaseHealth, getSystemSetting, bootstrapAdminAccount, disconnectDatabase } = require('./database');
const { safeResolve, sanitizeSlug, buildErrorPayload } = require('./security');
const { router: authRouter, verifyCsrf } = require('./auth');
const { router: accountRouter } = require('./account');
const { router: hostingRouter } = require('./hosting');
const { router: telegramRouter } = require('./telegram');
const { router: apkRouter } = require('./apk-builder');
const { router: fileManagerRouter } = require('./file-manager');
const { router: monitoringRouter } = require('./monitoring');
const { router: backupRouter } = require('./backup');
const { router: notificationsRouter } = require('./notifications');
const { router: billingRouter } = require('./billing');
const { router: supportRouter } = require('./support');
const { router: adminRouter } = require('./admin');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', 1);
ensureStorageDirs();

// Security Headers & Content Security Policy
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(cookieParser());

// Global API rate limiting
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again later.' },
});

// Public Health Check
app.get('/api/health', async (_req, res) => {
  const dbHealth = await checkDatabaseHealth();
  res.status(dbHealth.healthy ? 200 : 503).json({
    service: 'MHT HOSTER PRO',
    status: dbHealth.healthy ? 'healthy' : 'degraded',
    database: dbHealth,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// Maintenance mode gate for non-admin API routes
app.use('/api', async (req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/auth') || req.path.startsWith('/admin')) return next();
  try {
    const maint = await getSystemSetting('maintenanceMode', { enabled: false });
    if (maint?.enabled) {
      return res.status(503).json(buildErrorPayload(maint.message || 'Platform is under scheduled maintenance.'));
    }
  } catch {
    // allow through if DB temporarily unavailable
  }
  next();
});

// API Routes
app.use('/api/auth', authLimiter, authRouter);
app.use('/api', apiLimiter, verifyCsrf);
app.use('/api/account', accountRouter);
app.use('/api/hosting', hostingRouter);
app.use('/api/telegram', telegramRouter);
app.use('/api/apk', apkRouter);
app.use('/api/files', fileManagerRouter);
app.use('/api/monitoring', monitoringRouter);
app.use('/api/backups', backupRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/billing', billingRouter);
app.use('/api/support', supportRouter);
app.use('/api/admin', adminRouter);

// Served static websites with strict path isolation
app.use('/sites/:slug', (req, res, next) => {
  try {
    const slug = sanitizeSlug(req.params.slug);
    const siteDir = path.join(DIRS.sites, slug);
    if (!fs.existsSync(siteDir)) {
      return res.status(404).send('<h1>Site not found</h1>');
    }
    const reqPath = req.path === '/' ? 'index.html' : req.path;
    const target = safeResolve(siteDir, reqPath);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      return res.sendFile(target);
    }
    const fallback = path.join(siteDir, 'index.html');
    if (fs.existsSync(fallback)) return res.sendFile(fallback);
    res.status(404).send('<h1>404 - Page not found</h1>');
  } catch {
    res.status(403).send('<h1>Forbidden</h1>');
  }
});

// Static Frontend (flat-root assets)
app.get('/style.css', (_req, res) => res.sendFile(path.join(__dirname, 'style.css')));
app.get('/script.js', (_req, res) => res.sendFile(path.join(__dirname, 'script.js')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// API 404
app.use('/api/*', (_req, res) => {
  res.status(404).json(buildErrorPayload('API endpoint not found'));
});

// Global error handler
app.use((err, _req, res, _next) => {
  console.error('[SERVER_ERROR]', err.message);
  res.status(err.status || 500).json(buildErrorPayload('An unexpected server error occurred', err.message));
});

const server = http.createServer(app);

// WebSocket server for live status heartbeat notifications
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', ws => {
  ws.send(JSON.stringify({ type: 'connected', service: 'MHT HOSTER PRO', timestamp: new Date().toISOString() }));
  const interval = setInterval(() => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'heartbeat', uptime: Math.floor(process.uptime()) }));
    }
  }, 25000);
  ws.on('close', () => clearInterval(interval));
});

async function start() {
  await bootstrapAdminAccount();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[MHT HOSTER PRO] Server listening on http://0.0.0.0:${PORT}`);
  });
}

function shutdown(signal) {
  console.log(`[MHT HOSTER PRO] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await disconnectDatabase();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (require.main === module) {
  start().catch(err => {
    console.error('[STARTUP_ERROR]', err);
    process.exit(1);
  });
}

module.exports = { app, server };
