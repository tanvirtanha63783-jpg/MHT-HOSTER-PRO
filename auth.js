'use strict';

const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { getPrisma, writeAuditLog } = require('./database');
const { hashToken, generateCsrfToken, buildErrorPayload } = require('./security');

const router = express.Router();

const JWT_SECRET = () => process.env.JWT_SECRET || 'mht-dev-jwt-secret-change-in-production';
const SESSION_COOKIE = 'mht_session';
const CSRF_COOKIE = 'mht_csrf';
const SESSION_TTL_DAYS = Number(process.env.SESSION_TTL_DAYS || 30);

const registerSchema = z.object({
  email: z.string().email().max(180),
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, underscores, and hyphens'),
  fullName: z.string().min(1).max(80).optional(),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  identifier: z.string().min(1).max(180),
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().optional(),
});

const forgotSchema = z.object({
  email: z.string().email().max(180),
});

const resetSchema = z.object({
  token: z.string().min(16).max(256),
  password: z.string().min(8).max(128),
});

function parseDeviceLabel(ua = '') {
  const s = String(ua);
  const os = /Android/i.test(s)
    ? 'Android'
    : /iPhone|iPad/i.test(s)
      ? 'iOS'
      : /Windows/i.test(s)
        ? 'Windows'
        : /Mac OS X/i.test(s)
          ? 'macOS'
          : /Linux/i.test(s)
            ? 'Linux'
            : 'Unknown OS';
  const browser = /Edg/i.test(s)
    ? 'Edge'
    : /Chrome/i.test(s)
      ? 'Chrome'
      : /Firefox/i.test(s)
        ? 'Firefox'
        : /Safari/i.test(s)
          ? 'Safari'
          : 'Browser';
  return `${browser} on ${os}`;
}

function setSessionCookies(res, rawToken, csrfToken, ttlDays) {
  const isProd = process.env.NODE_ENV === 'production';
  const maxAgeMs = ttlDays * 24 * 60 * 60 * 1000;
  res.cookie(SESSION_COOKIE, rawToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    maxAge: maxAgeMs,
    path: '/',
  });
  res.cookie(CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure: isProd,
    sameSite: 'lax',
    maxAge: maxAgeMs,
    path: '/',
  });
}

function clearSessionCookies(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.clearCookie(CSRF_COOKIE, { path: '/' });
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    fullName: user.fullName,
    avatarUrl: user.avatarUrl,
    role: user.role,
    status: user.status,
    emailVerified: user.emailVerified,
    theme: user.theme,
    accentColor: user.accentColor,
    language: user.language,
    timezone: user.timezone,
    performanceMode: user.performanceMode,
    compactNav: user.compactNav,
    dashboardLayout: user.dashboardLayout,
    emailNotify: user.emailNotify,
    storageUsedBytes: Number(user.storageUsedBytes || 0),
    buildMinutesUsed: user.buildMinutesUsed || 0,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

async function createUserSession(req, res, user, ttlDays = SESSION_TTL_DAYS) {
  const db = getPrisma();
  const rawToken = jwt.sign({ sub: user.id, nonce: crypto.randomBytes(8).toString('hex') }, JWT_SECRET(), {
    expiresIn: `${ttlDays}d`,
  });
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  const userAgent = req.headers['user-agent'] || '';
  const ipAddress = req.ip || req.headers['x-forwarded-for'] || null;

  const session = await db.session.create({
    data: {
      userId: user.id,
      tokenHash,
      userAgent: String(userAgent).slice(0, 300),
      ipAddress: ipAddress ? String(ipAddress).split(',')[0].trim() : null,
      deviceLabel: parseDeviceLabel(userAgent),
      expiresAt,
    },
  });

  const csrfToken = generateCsrfToken();
  setSessionCookies(res, rawToken, csrfToken, ttlDays);
  return { session, csrfToken };
}

async function requireAuth(req, res, next) {
  try {
    const db = getPrisma();

    // Check API key header first
    const apiKeyHeader = req.headers['x-api-key'];
    if (apiKeyHeader && typeof apiKeyHeader === 'string') {
      const keyHash = hashToken(apiKeyHeader.trim());
      const keyRecord = await db.apiKey.findUnique({
        where: { keyHash },
        include: { user: true },
      });
      if (!keyRecord || keyRecord.revokedAt || !keyRecord.user || keyRecord.user.status === 'SUSPENDED') {
        return res.status(401).json(buildErrorPayload('Invalid or revoked API key'));
      }
      await db.apiKey.update({
        where: { id: keyRecord.id },
        data: { lastUsedAt: new Date(), usageCount: { increment: 1 } },
      });
      req.user = keyRecord.user;
      req.apiKey = keyRecord;
      return next();
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawToken = req.cookies?.[SESSION_COOKIE] || bearerToken;
    if (!rawToken) {
      return res.status(401).json(buildErrorPayload('Authentication required'));
    }

    let decoded;
    try {
      decoded = jwt.verify(rawToken, JWT_SECRET());
    } catch {
      clearSessionCookies(res);
      return res.status(401).json(buildErrorPayload('Session expired or invalid'));
    }

    const tokenHash = hashToken(rawToken);
    const session = await db.session.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!session || session.isRevoked || session.expiresAt < new Date() || !session.user) {
      clearSessionCookies(res);
      return res.status(401).json(buildErrorPayload('Session is no longer active'));
    }

    if (session.user.status === 'SUSPENDED') {
      clearSessionCookies(res);
      return res.status(403).json(buildErrorPayload('Your account has been suspended. Contact support.'));
    }

    // Touch lastUsedAt quietly every few minutes
    if (Date.now() - new Date(session.lastUsedAt).getTime() > 5 * 60 * 1000) {
      db.session.update({ where: { id: session.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }

    req.user = session.user;
    req.session = session;
    req.isApiKeyAuth = false;
    next();
  } catch (err) {
    console.error('[AUTH_ERROR]', err.message);
    return res.status(500).json(buildErrorPayload('Authentication verification failed'));
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'ADMIN') {
    return res.status(403).json(buildErrorPayload('Administrator privileges required'));
  }
  next();
}

function verifyCsrf(req, res, next) {
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) return next();
  // Skip CSRF check for API key authentication or auth entry points
  if (req.headers['x-api-key'] || req.headers.authorization?.startsWith('Bearer ')) return next();
  const cookieToken = req.cookies?.[CSRF_COOKIE];
  const headerToken = req.headers['x-csrf-token'];
  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return res.status(403).json(buildErrorPayload('CSRF validation failed. Please refresh the page and try again.'));
  }
  next();
}

router.get('/csrf', (req, res) => {
  const token = req.cookies?.[CSRF_COOKIE] || generateCsrfToken();
  res.cookie(CSRF_COOKIE, token, {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
  res.json({ csrfToken: token });
});

router.post('/register', async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json(buildErrorPayload('Invalid registration details', parsed.error.issues.map(i => i.message).join('; ')));
    }
    const email = parsed.data.email.trim().toLowerCase();
    const username = parsed.data.username.trim().toLowerCase();
    const fullName = (parsed.data.fullName || username).trim();
    const db = getPrisma();

    const existing = await db.user.findFirst({
      where: { OR: [{ email }, { username }] },
    });
    if (existing) {
      const field = existing.email === email ? 'Email address' : 'Username';
      return res.status(409).json(buildErrorPayload(`${field} is already registered`));
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const userCount = await db.user.count();
    const role = userCount === 0 ? 'ADMIN' : 'USER';

    const user = await db.user.create({
      data: {
        email,
        username,
        fullName,
        passwordHash,
        role,
        lastLoginAt: new Date(),
      },
    });

    await db.subscription.create({
      data: {
        userId: user.id,
        plan: role === 'ADMIN' ? 'BUSINESS' : 'FREE',
        websiteLimit: role === 'ADMIN' ? 100 : 3,
        botLimit: role === 'ADMIN' ? 50 : 2,
        apkBuildLimit: role === 'ADMIN' ? 500 : 10,
        storageLimitMb: role === 'ADMIN' ? 10240 : 500,
        buildMinutesMax: role === 'ADMIN' ? 1000 : 60,
        priceUsd: 0,
      },
    });

    await db.notification.create({
      data: {
        userId: user.id,
        type: 'SYSTEM',
        title: 'Welcome to MHT HOSTER PRO',
        message: 'Your account is ready. Deploy a website, Telegram bot, or build an Android APK.',
      },
    });

    const { csrfToken } = await createUserSession(req, res, user, SESSION_TTL_DAYS);
    await writeAuditLog({
      userId: user.id,
      action: 'AUTH_REGISTER',
      entityType: 'user',
      entityId: user.id,
      ipAddress: req.ip,
      metadata: { role },
    });

    return res.status(201).json({ user: sanitizeUser(user), csrfToken });
  } catch (err) {
    console.error('[REGISTER_ERROR]', err.message);
    return res.status(500).json(buildErrorPayload('Unable to create account right now', err.message));
  }
});

router.post('/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json(buildErrorPayload('Please enter your email/username and password'));
    }
    const identifier = parsed.data.identifier.trim().toLowerCase();
    const db = getPrisma();

    const user = await db.user.findFirst({
      where: { OR: [{ email: identifier }, { username: identifier }] },
    });

    if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) {
      return res.status(401).json(buildErrorPayload('Invalid credentials'));
    }
    if (user.status === 'SUSPENDED') {
      return res.status(403).json(buildErrorPayload('Account suspended. Please contact support.'));
    }

    const ttlDays = parsed.data.rememberMe ? 30 : 7;
    await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const { csrfToken } = await createUserSession(req, res, user, ttlDays);

    await db.notification.create({
      data: {
        userId: user.id,
        type: 'LOGIN_ALERT',
        title: 'New Sign-In Detected',
        message: `Signed in from ${parseDeviceLabel(req.headers['user-agent'] || '')}.`,
      },
    });

    await writeAuditLog({
      userId: user.id,
      action: 'AUTH_LOGIN',
      entityType: 'user',
      entityId: user.id,
      ipAddress: req.ip,
    });

    return res.json({ user: sanitizeUser(user), csrfToken });
  } catch (err) {
    console.error('[LOGIN_ERROR]', err.message);
    return res.status(500).json(buildErrorPayload('Unable to sign in right now', err.message));
  }
});

router.post('/logout', async (req, res) => {
  try {
    const rawToken = req.cookies?.[SESSION_COOKIE];
    if (rawToken) {
      const db = getPrisma();
      await db.session.updateMany({
        where: { tokenHash: hashToken(rawToken) },
        data: { isRevoked: true },
      });
    }
  } catch {
    // proceed to clear cookies
  }
  clearSessionCookies(res);
  res.json({ success: true });
});

router.get('/me', requireAuth, async (req, res) => {
  const db = getPrisma();
  const sub = await db.subscription.findFirst({
    where: { userId: req.user.id, status: 'active' },
    orderBy: { createdAt: 'desc' },
  });
  res.json({
    user: sanitizeUser(req.user),
    subscription: sub,
    csrfToken: req.cookies?.[CSRF_COOKIE] || generateCsrfToken(),
  });
});

router.post('/forgot-password', async (req, res) => {
  const parsed = forgotSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Please provide a valid email address'));
  }
  const email = parsed.data.email.trim().toLowerCase();
  const db = getPrisma();
  const user = await db.user.findUnique({ where: { email } });

  // Always return neutral response to prevent email enumeration
  const response = {
    message: 'If an account exists for that email, password reset instructions have been prepared.',
    emailConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
  };

  if (user) {
    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = hashToken(rawResetToken);
    const resetTokenExpires = new Date(Date.now() + 60 * 60 * 1000);
    await db.user.update({
      where: { id: user.id },
      data: { resetTokenHash, resetTokenExpires },
    });

    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: Number(process.env.SMTP_PORT || 587),
          secure: Number(process.env.SMTP_PORT) === 465,
          auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        });
        const resetUrl = `${process.env.APP_URL || ''}/#reset-password?token=${rawResetToken}`;
        await transporter.sendMail({
          from: process.env.SMTP_FROM || 'no-reply@mhthoster.pro',
          to: user.email,
          subject: 'MHT HOSTER PRO Password Reset',
          text: `Use this link to reset your password (expires in 1 hour): ${resetUrl}`,
        });
      } catch (mailErr) {
        console.error('[SMTP_ERROR]', mailErr.message);
      }
    } else if (process.env.NODE_ENV !== 'production') {
      response.devResetToken = rawResetToken;
    }

    await writeAuditLog({
      userId: user.id,
      action: 'AUTH_FORGOT_PASSWORD',
      entityType: 'user',
      entityId: user.id,
      ipAddress: req.ip,
    });
  }

  return res.json(response);
});

router.post('/reset-password', async (req, res) => {
  const parsed = resetSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Invalid token or password (minimum 8 characters)'));
  }
  const db = getPrisma();
  const tokenHash = hashToken(parsed.data.token);
  const user = await db.user.findFirst({
    where: {
      resetTokenHash: tokenHash,
      resetTokenExpires: { gt: new Date() },
    },
  });
  if (!user) {
    return res.status(400).json(buildErrorPayload('Reset token is invalid or has expired'));
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  await db.user.update({
    where: { id: user.id },
    data: { passwordHash, resetTokenHash: null, resetTokenExpires: null },
  });
  await db.session.updateMany({ where: { userId: user.id }, data: { isRevoked: true } });

  await writeAuditLog({
    userId: user.id,
    action: 'AUTH_RESET_PASSWORD',
    entityType: 'user',
    entityId: user.id,
    ipAddress: req.ip,
  });

  res.json({ message: 'Password updated successfully. Please sign in again.' });
});

module.exports = {
  router,
  requireAuth,
  requireAdmin,
  verifyCsrf,
  sanitizeUser,
};
