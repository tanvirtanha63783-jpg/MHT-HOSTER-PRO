'use strict';

const express = require('express');
const { z } = require('zod');
const { getPrisma } = require('./database');
const { requireAuth } = require('./auth');
const { buildErrorPayload } = require('./security');

const router = express.Router();

const HELP_ARTICLES = [
  {
    id: 'deploy-static',
    category: 'Website Hosting',
    title: 'How to Deploy a Static Website or ZIP Archive',
    content: 'Create a new Website project under Web Hosting, choose Local Static Hosting, upload your HTML/CSS/JS files or a ZIP archive containing index.html, and click Deploy.',
  },
  {
    id: 'render-setup',
    category: 'Website Hosting',
    title: 'Connecting Render as a Hosting Provider',
    content: 'Generate an API key from your Render dashboard and configure RENDER_API_KEY in your server environment. For new Render services, provide a Git repository URL.',
  },
  {
    id: 'telegram-247',
    category: 'Telegram Bots',
    title: 'Keeping Python Telegram Bots Online 24/7',
    content: 'MHT HOSTER PRO runs Python bots inside the dedicated worker.py service with isolated virtual environments and automatic crash recovery. Deploy worker.py on a non-sleeping Render Background Worker or VPS.',
  },
  {
    id: 'apk-requirements',
    category: 'APK Builder',
    title: 'Requirements for Real Android APK Builds',
    content: 'The host building APKs must have OpenJDK 17 (javac), Gradle, and Android SDK (ANDROID_HOME). If these tools are absent on a lightweight web host, run the build worker on a Docker/VPS host with the SDK installed.',
  },
];

const FAQS = [
  { q: 'Why does ClaudeHoster show not configured?', a: 'There is no public official ClaudeHoster REST API built in. Configure CLAUDEHOSTER_API_URL and CLAUDEHOSTER_API_KEY if you have a private API endpoint, or use Render / Local Static Hosting.' },
  { q: 'Are my Telegram bot tokens safe?', a: 'Yes. Bot tokens are encrypted with AES-256-GCM at rest, redacted from all runtime logs, and never sent back to frontend JavaScript.' },
  { q: 'How do custom domains verify SSL?', a: 'Add the generated TXT verification record and CNAME record at your DNS provider. Click Verify to run live DNS resolution and TLS certificate checks.' },
];

router.get('/articles', (_req, res) => {
  res.json({ articles: HELP_ARTICLES, faqs: FAQS });
});

router.use(requireAuth);

const ticketSchema = z.object({
  subject: z.string().min(4).max(140),
  category: z.string().max(40).default('general'),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  body: z.string().min(10).max(2000),
});

router.get('/tickets', async (req, res) => {
  const db = getPrisma();
  const where = req.user.role === 'ADMIN' ? {} : { userId: req.user.id };
  const tickets = await db.supportTicket.findMany({
    where,
    include: {
      replies: { orderBy: { createdAt: 'asc' }, include: { user: { select: { username: true, role: true } } } },
      user: { select: { username: true, email: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  res.json({ tickets });
});

router.post('/tickets', async (req, res) => {
  const parsed = ticketSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Please provide a subject and detailed message (min 10 chars)'));
  }
  const db = getPrisma();
  const ticket = await db.supportTicket.create({
    data: {
      userId: req.user.id,
      subject: parsed.data.subject,
      category: parsed.data.category,
      priority: parsed.data.priority,
      status: 'OPEN',
      replies: {
        create: {
          userId: req.user.id,
          isStaff: req.user.role === 'ADMIN',
          body: parsed.data.body,
        },
      },
    },
    include: { replies: true },
  });
  res.status(201).json({ ticket });
});

router.post('/tickets/:id/reply', async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (body.length < 2) return res.status(400).json(buildErrorPayload('Reply message cannot be empty'));
  const db = getPrisma();
  const ticket = await db.supportTicket.findUnique({ where: { id: req.params.id } });
  if (!ticket || (ticket.userId !== req.user.id && req.user.role !== 'ADMIN')) {
    return res.status(404).json(buildErrorPayload('Ticket not found'));
  }
  const isStaff = req.user.role === 'ADMIN';
  const reply = await db.ticketReply.create({
    data: { ticketId: ticket.id, userId: req.user.id, isStaff, body },
  });
  await db.supportTicket.update({
    where: { id: ticket.id },
    data: { status: isStaff ? 'WAITING_FOR_RESPONSE' : 'IN_PROGRESS' },
  });
  res.status(201).json({ reply });
});

router.patch('/tickets/:id/status', async (req, res) => {
  const status = req.body.status;
  if (!['OPEN', 'IN_PROGRESS', 'WAITING_FOR_RESPONSE', 'RESOLVED'].includes(status)) {
    return res.status(400).json(buildErrorPayload('Invalid ticket status'));
  }
  const db = getPrisma();
  const ticket = await db.supportTicket.findUnique({ where: { id: req.params.id } });
  if (!ticket || (ticket.userId !== req.user.id && req.user.role !== 'ADMIN')) {
    return res.status(404).json(buildErrorPayload('Ticket not found'));
  }
  const updated = await db.supportTicket.update({ where: { id: ticket.id }, data: { status } });
  res.json({ ticket: updated });
});

module.exports = { router };
