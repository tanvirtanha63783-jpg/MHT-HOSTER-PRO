'use strict';

/* =====================================================================
   MHT HOSTER PRO - Frontend Single Page Application
   No emojis, real API integration, SSE streaming, EN/BN i18n, Canvas charts
   ===================================================================== */

const state = {
  user: null,
  csrfToken: '',
  currentView: 'dashboard',
  projects: { websites: [], bots: [], apks: [] },
  unreadCount: 0,
  lang: 'en',
  activeFileProjectId: null,
  activeFilePath: '',
  editorDirty: false,
};

const I18N = {
  en: {
    searchPlaceholder: 'Search projects, bots, logs...',
    dashboard: 'Dashboard',
    hosting: 'Web Hosting',
    telegram: 'Telegram Bots',
    apk: 'APK Builder',
    projects: 'My Projects',
    files: 'File Manager',
    monitoring: 'Analytics & Monitor',
    terminal: 'Terminal & Logs',
    notifications: 'Notifications',
    backups: 'Backups',
    api: 'API & Webhooks',
    templates: 'Templates',
    billing: 'Billing',
    support: 'Support Center',
    settings: 'Account Settings',
    admin: 'Admin Panel',
    welcome: 'Control Center',
  },
  bn: {
    searchPlaceholder: 'প্রজেক্ট, বট বা লগ খুঁজুন...',
    dashboard: 'ড্যাশবোর্ড',
    hosting: 'ওয়েব হোস্টিং',
    telegram: 'টেলিগ্রাম বট',
    apk: 'APK বিল্ডার',
    projects: 'আমার প্রজেক্ট',
    files: 'ফাইল ম্যানেজার',
    monitoring: 'অ্যানালিটিক্স ও মনিটর',
    terminal: 'টার্মিনাল ও লগ',
    notifications: 'নোটিফিকেশন',
    backups: 'ব্যাকআপ',
    api: 'API ও ওয়েবহুক',
    templates: 'টেমপ্লেট',
    billing: 'বিলিং',
    support: 'সাপোর্ট সেন্টার',
    settings: 'অ্যাকাউন্ট সেটিংস',
    admin: 'অ্যাডমিন প্যানেল',
    welcome: 'কন্ট্রোল সেন্টার',
  },
};

function t(key) {
  return (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
}

const ICONS = {
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
  hosting: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  telegram: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2 11 13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  apk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  projects: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  files: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  monitoring: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
  terminal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  notifications: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
  backups: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  api: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
  templates: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></svg>',
  billing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>',
  support: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
};

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function badgeClass(status) {
  if (status === 'RUNNING') return 'badge badge-running';
  if (status === 'FAILED' || status === 'CRASHED') return 'badge badge-failed';
  if (status === 'BUILDING' || status === 'DEPLOYING') return 'badge badge-building';
  return 'badge badge-stopped';
}

function toast(msg, isError = false) {
  const el = document.createElement('div');
  el.className = `toast ${isError ? 'error' : ''}`;
  el.textContent = msg;
  document.getElementById('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function openModal(html) {
  const panel = document.getElementById('modalPanel');
  panel.innerHTML = html;
  document.getElementById('modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.add('hidden');
  document.getElementById('modalPanel').innerHTML = '';
}

document.getElementById('modalBackdrop').addEventListener('click', e => {
  if (e.target.id === 'modalBackdrop') closeModal();
});

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (!(options.body instanceof FormData) && options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (state.csrfToken && !['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase())) {
    headers['X-CSRF-Token'] = state.csrfToken;
  }
  const resp = await fetch(path, {
    credentials: 'include',
    ...options,
    headers,
    body: options.body instanceof FormData
      ? options.body
      : options.body && typeof options.body === 'object'
        ? JSON.stringify(options.body)
        : options.body,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.message || data.error || `Request failed (${resp.status})`);
    err.payload = data;
    throw err;
  }
  return data;
}

function applyPreferences(user) {
  if (!user) return;
  document.body.classList.toggle('theme-light', user.theme === 'light');
  document.body.classList.remove('perf-high', 'perf-balanced', 'perf-lite');
  document.body.classList.add(`perf-${user.performanceMode || 'balanced'}`);
  document.body.classList.toggle('compact-nav', Boolean(user.compactNav));
  if (user.accentColor) document.documentElement.style.setProperty('--accent', user.accentColor);
  state.lang = user.language || 'en';
}

function observeReveals() {
  const els = document.querySelectorAll('.reveal');
  if (document.body.classList.contains('perf-lite') || !('IntersectionObserver' in window)) {
    els.forEach(el => el.classList.add('visible'));
    return;
  }
  const io = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        io.unobserve(entry.target);
      }
    });
  }, { threshold: 0.08 });
  els.forEach(el => io.observe(el));
}

function buildNav() {
  const navItems = [
    { section: 'Platform' },
    { id: 'dashboard', label: t('dashboard') },
    { id: 'hosting', label: t('hosting') },
    { id: 'telegram', label: t('telegram') },
    { id: 'apk', label: t('apk') },
    { id: 'projects', label: t('projects') },
    { id: 'files', label: t('files') },
    { section: 'Operations' },
    { id: 'monitoring', label: t('monitoring') },
    { id: 'terminal', label: t('terminal') },
    { id: 'notifications', label: t('notifications'), badge: state.unreadCount || null },
    { id: 'backups', label: t('backups') },
    { id: 'templates', label: t('templates') },
    { section: 'Account' },
    { id: 'api', label: t('api') },
    { id: 'billing', label: t('billing') },
    { id: 'support', label: t('support') },
    { id: 'settings', label: t('settings') },
  ];
  navItems.push({ section: 'Administration' }, { id: 'admin', label: t('admin') });

  const sidebarNav = document.getElementById('sidebarNav');
  sidebarNav.innerHTML = navItems.map(item => {
    if (item.section) return `<div class="nav-section-title">${esc(item.section)}</div>`;
    return `<button class="nav-item ${state.currentView === item.id ? 'active' : ''}" data-view="${item.id}">
      ${ICONS[item.id] || ''}
      <span class="nav-label">${esc(item.label)}</span>
      ${item.badge ? `<span class="nav-badge">${item.badge}</span>` : ''}
    </button>`;
  }).join('');

  sidebarNav.querySelectorAll('[data-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      navigate(btn.dataset.view);
      document.getElementById('sidebar').classList.remove('open');
    });
  });

  const mobileIds = ['dashboard', 'hosting', 'telegram', 'apk', 'settings'];
  const bottom = document.getElementById('mobileBottomNav');
  bottom.innerHTML = mobileIds.map(id => `<button class="${state.currentView === id ? 'active' : ''}" data-view="${id}">
    <span style="width:20px;height:20px;display:block;">${ICONS[id]}</span>
    <span>${esc(id === 'hosting' ? 'Web' : id === 'telegram' ? 'Bots' : id === 'apk' ? 'APK' : id === 'settings' ? 'More' : 'Home')}</span>
  </button>`).join('');
  bottom.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.view)));
}

async function navigate(view) {
  if (state.editorDirty && !confirm('You have unsaved editor changes. Leave anyway?')) return;
  state.editorDirty = false;
  state.currentView = view;
  buildNav();
  const root = document.getElementById('viewRoot');
  root.innerHTML = '<div class="glass-card"><div class="skeleton" style="width:45%;margin-bottom:12px;"></div><div class="skeleton" style="width:85%;"></div></div>';

  try {
    switch (view) {
      case 'dashboard': await renderDashboard(root); break;
      case 'hosting': await renderHosting(root); break;
      case 'telegram': await renderTelegram(root); break;
      case 'apk': await renderApkBuilder(root); break;
      case 'projects': await renderProjects(root); break;
      case 'files': await renderFileManager(root); break;
      case 'monitoring': await renderMonitoring(root); break;
      case 'terminal': await renderTerminal(root); break;
      case 'notifications': await renderNotifications(root); break;
      case 'backups': await renderBackups(root); break;
      case 'templates': await renderTemplates(root); break;
      case 'api': await renderApiWebhooks(root); break;
      case 'billing': await renderBilling(root); break;
      case 'support': await renderSupport(root); break;
      case 'settings': await renderSettings(root); break;
      case 'admin': await renderAdmin(root); break;
      default: await renderDashboard(root);
    }
    observeReveals();
  } catch (err) {
    root.innerHTML = `<div class="glass-card"><h3 style="margin-top:0;color:#f87171;">Unable to Load View</h3><p class="muted">${esc(err.message)}</p></div>`;
  }
}

async function loadAnnouncements() {
  try {
    const data = await api('/api/notifications/announcements');
    const zone = document.getElementById('announcementZone');
    zone.innerHTML = (data.announcements || []).map(a => `
      <div class="announcement-banner reveal">
        <div><strong>${esc(a.title)}</strong> <span class="badge badge-building">${esc(a.type)}</span><div class="muted">${esc(a.body)}</div></div>
        <button class="btn btn-sm" data-dismiss="${a.id}">Dismiss</button>
      </div>
    `).join('');
    zone.querySelectorAll('[data-dismiss]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await api(`/api/notifications/announcements/${btn.dataset.dismiss}/dismiss`, { method: 'POST' });
        btn.closest('.announcement-banner').remove();
      });
    });
  } catch { /* ignore */ }
}

function drawBarChart(canvasId, labels, values) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 400;
  const h = canvas.clientHeight || 190;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(...values, 1);
  const gap = 18;
  const barW = Math.max(24, (w - gap * (values.length + 1)) / Math.max(values.length, 1));
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#38bdf8';

  values.forEach((v, i) => {
    const barH = Math.max(6, ((h - 48) * v) / max);
    const x = gap + i * (barW + gap);
    const y = h - 28 - barH;
    const grad = ctx.createLinearGradient(0, y, 0, h - 28);
    grad.addColorStop(0, accent);
    grad.addColorStop(1, 'rgba(129,140,248,0.4)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, 8);
    ctx.fill();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(labels[i], x + barW / 2, h - 10);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 12px Inter, sans-serif';
    ctx.fillText(String(v), x + barW / 2, y - 6);
  });
}

async function renderDashboard(root) {
  const data = await api('/api/account/dashboard');
  const s = data.stats;
  state.unreadCount = (data.recentNotifications || []).filter(n => !n.isRead).length;

  root.innerHTML = `
    <div class="page-header reveal">
      <div>
        <h1 class="page-title">${esc(data.user.fullName || data.user.username)} — ${t('welcome')}</h1>
        <p class="page-subtitle">Real-time overview of websites, Telegram bots, Android APK builds, and system resources.</p>
      </div>
      <div class="row">
        <button class="btn btn-primary" onclick="navigate('hosting')">New Website</button>
        <button class="btn" onclick="navigate('telegram')">Deploy Bot</button>
        <button class="btn" onclick="navigate('apk')">Build APK</button>
      </div>
    </div>

    <div class="grid-stats">
      ${[
        ['Websites', s.totalWebsites, 'hosting'],
        ['Telegram Bots', s.totalBots, 'telegram'],
        ['APK Projects', s.totalApkProjects, 'apk'],
        ['Active Services', s.activeServices, 'monitoring'],
        ['Stopped Services', s.stoppedServices, 'projects'],
        ['Deployments', s.totalDeployments, 'templates'],
        ['Successful Builds', s.successfulBuilds, 'backups'],
        ['Failed Builds', s.failedBuilds, 'terminal'],
      ].map(([label, val, icon]) => `
        <div class="glass-card stat-card reveal">
          <div class="stat-top"><span>${label}</span><span class="stat-icon">${ICONS[icon]}</span></div>
          <div class="stat-value">${val}</div>
        </div>
      `).join('')}
    </div>

    <div class="grid-2">
      <div class="glass-card reveal">
        <h3 style="margin-top:0;">Platform Overview</h3>
        <canvas id="dashChart" class="chart-canvas"></canvas>
      </div>
      <div class="glass-card reveal">
        <h3 style="margin-top:0;">Resource Usage</h3>
        <div class="mb-2">
          <div class="row between muted mb-1"><span>Storage</span><span>${fmtBytes(s.storageUsedBytes)} / ${fmtBytes(s.storageLimitBytes)}</span></div>
          <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Math.round((s.storageUsedBytes / Math.max(s.storageLimitBytes, 1)) * 100))}%"></div></div>
        </div>
        <div class="grid-2" style="gap:10px;">
          <div class="glass-card" style="padding:12px;"><div class="muted">CPU (Workers)</div><strong>${s.cpuPercent !== null ? `${s.cpuPercent}%` : 'Unavailable'}</strong></div>
          <div class="glass-card" style="padding:12px;"><div class="muted">RAM (Workers)</div><strong>${s.ramMb !== null ? `${s.ramMb} MB` : 'Unavailable'}</strong></div>
          <div class="glass-card" style="padding:12px;"><div class="muted">Bandwidth</div><strong>${s.bandwidthBytes !== null ? fmtBytes(s.bandwidthBytes) : 'Not metered'}</strong></div>
          <div class="glass-card" style="padding:12px;"><div class="muted">Bot Uptime</div><strong>${Math.floor(s.totalBotUptimeSec / 60)} min</strong></div>
        </div>
      </div>
    </div>

    <div class="grid-2 mt-2">
      <div class="glass-card reveal">
        <h3 style="margin-top:0;">Recent Notifications</h3>
        ${(data.recentNotifications || []).length === 0 ? '<div class="empty-state">No notifications yet.</div>' :
          data.recentNotifications.map(n => `<div style="padding:9px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><strong>${esc(n.title)}</strong><div class="muted">${esc(n.message)}</div></div>`).join('')}
      </div>
      <div class="glass-card reveal">
        <h3 style="margin-top:0;">Recent Activity</h3>
        ${(data.recentActivities || []).length === 0 ? '<div class="empty-state">No activity recorded yet.</div>' :
          data.recentActivities.map(a => `<div class="row between" style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><span>${esc(a.action)}</span><span class="muted">${new Date(a.createdAt).toLocaleString()}</span></div>`).join('')}
      </div>
    </div>
  `;

  drawBarChart('dashChart', ['Sites', 'Bots', 'APKs', 'Active', 'Deploys', 'Builds'], [
    s.totalWebsites, s.totalBots, s.totalApkProjects, s.activeServices, s.totalDeployments, s.successfulBuilds,
  ]);
}

async function renderHosting(root) {
  const [data, tpls] = await Promise.all([api('/api/hosting'), api('/api/hosting/templates')]);
  state.projects.websites = data.websites || [];

  root.innerHTML = `
    <div class="page-header reveal">
      <div>
        <h1 class="page-title">${t('hosting')}</h1>
        <p class="page-subtitle">Deploy static sites locally, connect Render API v1, or configure ClaudeHoster & custom domains.</p>
      </div>
      <button id="newWebsiteBtn" class="btn btn-primary">Create Website Project</button>
    </div>

    ${state.projects.websites.length === 0 ? `<div class="glass-card empty-state reveal"><p>No websites created yet. Start with a template or upload a ZIP archive.</p></div>` : `
      <div class="grid-2">
        ${state.projects.websites.map(w => `
          <div class="glass-card reveal">
            <div class="row between mb-1">
              <strong>${esc(w.name)}</strong>
              <span class="${badgeClass(w.status)}">${esc(w.status)}</span>
            </div>
            <div class="muted mb-1">Provider: ${esc(w.website?.provider)} | Framework: ${esc(w.website?.framework)} | Size: ${fmtBytes(w.storageBytes)}</div>
            ${w.website?.liveUrl ? `<div class="mb-2"><a href="${esc(w.website.liveUrl)}" target="_blank" style="color:var(--accent);">${esc(w.website.liveUrl)}</a></div>` : '<div class="muted mb-2">Not deployed yet</div>'}
            <div class="row">
              <label class="btn btn-sm" style="cursor:pointer;">Upload Files/ZIP <input type="file" multiple hidden data-upload-site="${w.id}" /></label>
              <button class="btn btn-primary btn-sm" data-deploy-site="${w.id}">Deploy</button>
              <button class="btn btn-sm" data-restart-site="${w.id}">Restart</button>
              <button class="btn btn-sm" data-stop-site="${w.id}">Stop</button>
              <button class="btn btn-sm" data-domain-site="${w.id}">Domains</button>
              <button class="btn btn-sm" data-files-site="${w.id}">Files</button>
              <button class="btn btn-danger btn-sm" data-delete-site="${w.id}">Delete</button>
            </div>
            ${(w.domains || []).length ? `<div class="mt-2">${w.domains.map(d => `<div class="row between muted"><span>${esc(d.hostname)} (${esc(d.status)}, SSL: ${esc(d.sslStatus)})</span><button class="btn btn-sm" data-verify-domain="${d.id}">Verify DNS</button></div>`).join('')}</div>` : ''}
          </div>
        `).join('')}
      </div>
    `}
  `;

  document.getElementById('newWebsiteBtn').onclick = () => {
    openModal(`
      <h3 style="margin-top:0;">Create Website Project</h3>
      <form id="createSiteForm">
        <div class="field"><label>Project Name</label><input id="siteName" required placeholder="My Portfolio" /></div>
        <div class="field"><label>Desired URL Slug (optional)</label><input id="siteSlug" placeholder="my-portfolio" /></div>
        <div class="field"><label>Hosting Provider</label>
          <select id="siteProvider">
            <option value="LOCAL_STATIC">Local Static Hosting (Instant ZIP / HTML)</option>
            <option value="RENDER">Render API v1 (Requires API Key + Git Repo)</option>
            <option value="CLAUDEHOSTER">ClaudeHoster (Requires Official API Env Config)</option>
          </select>
        </div>
        <div class="field"><label>Framework</label>
          <select id="siteFramework"><option value="static">Static HTML/CSS/JS</option><option value="node">Node.js</option><option value="php">PHP</option></select>
        </div>
        <div class="field"><label>Starter Template (optional)</label>
          <select id="siteTemplate"><option value="">Blank Project</option>${tpls.templates.map(tp => `<option value="${tp.id}">${esc(tp.name)}</option>`).join('')}</select>
        </div>
        <div class="row" style="justify-content:flex-end;">
          <button type="button" class="btn" onclick="closeModal()">Cancel</button>
          <button type="submit" class="btn btn-primary">Create</button>
        </div>
      </form>
    `);
    document.getElementById('createSiteForm').onsubmit = async e => {
      e.preventDefault();
      try {
        await api('/api/hosting', {
          method: 'POST',
          body: {
            name: document.getElementById('siteName').value,
            desiredName: document.getElementById('siteSlug').value || undefined,
            provider: document.getElementById('siteProvider').value,
            framework: document.getElementById('siteFramework').value,
            templateId: document.getElementById('siteTemplate').value || undefined,
          },
        });
        closeModal();
        toast('Website project created.');
        navigate('hosting');
      } catch (err) { toast(err.message, true); }
    };
  };

  root.querySelectorAll('[data-upload-site]').forEach(inp => {
    inp.onchange = async () => {
      const fd = new FormData();
      [...inp.files].forEach(f => fd.append('files', f));
      try {
        await api(`/api/hosting/${inp.dataset.uploadSite}/upload`, { method: 'POST', body: fd });
        toast('Files uploaded and extracted.');
        navigate('hosting');
      } catch (err) { toast(err.message, true); }
    };
  });

  root.querySelectorAll('[data-deploy-site]').forEach(btn => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/hosting/${btn.dataset.deploySite}/deploy`, { method: 'POST', body: {} });
        toast(`Deployed successfully! ${res.liveUrl || ''}`);
        navigate('hosting');
      } catch (err) { toast(err.message, true); }
    };
  });

  root.querySelectorAll('[data-restart-site]').forEach(btn => btn.onclick = async () => {
    try { await api(`/api/hosting/${btn.dataset.restartSite}/restart`, { method: 'POST' }); toast('Restarted.'); navigate('hosting'); }
    catch (err) { toast(err.message, true); }
  });
  root.querySelectorAll('[data-stop-site]').forEach(btn => btn.onclick = async () => {
    try { await api(`/api/hosting/${btn.dataset.stopSite}/stop`, { method: 'POST' }); toast('Stopped.'); navigate('hosting'); }
    catch (err) { toast(err.message, true); }
  });
  root.querySelectorAll('[data-files-site]').forEach(btn => btn.onclick = () => {
    state.activeFileProjectId = btn.dataset.filesSite;
    navigate('files');
  });
  root.querySelectorAll('[data-delete-site]').forEach(btn => btn.onclick = async () => {
    if (!confirm('Delete this website project permanently?')) return;
    await api(`/api/hosting/${btn.dataset.deleteSite}`, { method: 'DELETE' });
    toast('Website deleted.');
    navigate('hosting');
  });
  root.querySelectorAll('[data-domain-site]').forEach(btn => btn.onclick = () => {
    openModal(`
      <h3 style="margin-top:0;">Add Custom Domain</h3>
      <form id="addDomForm">
        <div class="field"><label>Domain Hostname</label><input id="domHost" required placeholder="app.example.com" /></div>
        <div class="row" style="justify-content:flex-end;">
          <button type="button" class="btn" onclick="closeModal()">Cancel</button>
          <button type="submit" class="btn btn-primary">Add Domain</button>
        </div>
      </form>
    `);
    document.getElementById('addDomForm').onsubmit = async e => {
      e.preventDefault();
      try {
        const res = await api(`/api/hosting/${btn.dataset.domainSite}/domains`, { method: 'POST', body: { hostname: document.getElementById('domHost').value } });
        openModal(`
          <h3 style="margin-top:0;">DNS Configuration Required</h3>
          <p class="muted">Add these records at your DNS provider, then click Verify DNS.</p>
          <div class="terminal-box">TXT Host: ${esc(res.instructions.txtRecord.host)}
TXT Value: ${esc(res.instructions.txtRecord.value)}

CNAME Host: ${esc(res.instructions.cnameRecord.host)}
CNAME Target: ${esc(res.instructions.cnameRecord.value)}</div>
          <div class="row mt-2" style="justify-content:flex-end;"><button class="btn btn-primary" onclick="closeModal();navigate('hosting')">Done</button></div>
        `);
      } catch (err) { toast(err.message, true); }
    };
  });
  root.querySelectorAll('[data-verify-domain]').forEach(btn => btn.onclick = async () => {
    try {
      const res = await api(`/api/hosting/domains/${btn.dataset.verifyDomain}/verify`, { method: 'POST' });
      toast(`Domain status: ${res.domain.status} (SSL: ${res.checks.sslStatus})`);
      navigate('hosting');
    } catch (err) { toast(err.message, true); }
  });
}

async function renderTelegram(root) {
  const [data, tpls] = await Promise.all([api('/api/telegram'), api('/api/telegram/templates')]);
  state.projects.bots = data.bots || [];

  root.innerHTML = `
    <div class="page-header reveal">
      <div>
        <h1 class="page-title">${t('telegram')} — 24/7 Python Worker</h1>
        <p class="page-subtitle">Running: <strong>${data.runningCount || 0} / ${data.botLimit || 10}</strong> — ${esc(data.workerLimitations || '')}</p>
      </div>
      <button id="newBotBtn" class="btn btn-primary">Deploy Telegram Bot</button>
    </div>

    ${state.projects.bots.length === 0 ? `<div class="glass-card empty-state reveal"><p>No Telegram bots deployed yet. Validate a bot token to get started.</p></div>` : `
      <div class="grid-2">
        ${state.projects.bots.map(b => {
          const tb = b.telegramBot || {};
          return `
            <div class="glass-card reveal">
              <div class="row between mb-1">
                <div><strong>${esc(tb.botName || b.name)}</strong> <span class="muted">@${esc(tb.botUsername || '')}</span></div>
                <span class="${badgeClass(b.status)}">${esc(b.status)}</span>
              </div>
              <div class="muted mb-1">Token: ${esc(tb.tokenFingerprint || 'Encrypted')} | Mode: ${esc(tb.runMode || 'polling')} | Entry: ${esc(tb.entryFile || 'bot.py')}</div>
              <div class="muted mb-2">${tb.tokenConfigNote ? esc(tb.tokenConfigNote) : 'Upload Python code or ZIP to inspect.'}</div>
              <div class="row">
                <label class="btn btn-sm" style="cursor:pointer;">Update Code <input type="file" multiple hidden data-upload-bot="${b.id}" /></label>
                <button class="btn btn-success btn-sm" data-start-bot="${b.id}">Start</button>
                <button class="btn btn-sm" data-stop-bot="${b.id}">Stop</button>
                <button class="btn btn-sm" data-restart-bot="${b.id}">Restart</button>
                <button class="btn btn-sm" data-logs-bot="${b.id}">View Logs</button>
                <button class="btn btn-danger btn-sm" data-del-bot="${b.id}">Delete</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('newBotBtn').onclick = () => {
    openModal(`
      <h3 style="margin-top:0;">Deploy Python Telegram Bot</h3>
      <div class="field"><label>Step 1: Telegram Bot Token</label><input id="botTokenInput" type="password" placeholder="123456789:AA..." /></div>
      <div class="row mb-2"><button id="validateTokenBtn" class="btn btn-sm btn-primary">Validate Token</button><span id="tokenInfo" class="muted"></span></div>
      <div class="field"><label>Starter Template (optional)</label>
        <select id="botTemplate"><option value="">Upload my own code later</option>${tpls.templates.map(tp => `<option value="${tp.id}">${esc(tp.name)}</option>`).join('')}</select>
      </div>
      <div class="row" style="justify-content:flex-end;">
        <button class="btn" onclick="closeModal()">Cancel</button>
        <button id="createBotConfirm" class="btn btn-primary">Create Bot Project</button>
      </div>
    `);
    document.getElementById('validateTokenBtn').onclick = async () => {
      try {
        const res = await api('/api/telegram/validate-token', { method: 'POST', body: { token: document.getElementById('botTokenInput').value } });
        document.getElementById('tokenInfo').textContent = `Verified: ${res.bot.botName} (@${res.bot.botUsername})`;
      } catch (err) { document.getElementById('tokenInfo').textContent = err.message; }
    };
    document.getElementById('createBotConfirm').onclick = async () => {
      try {
        await api('/api/telegram', {
          method: 'POST',
          body: {
            token: document.getElementById('botTokenInput').value,
            templateId: document.getElementById('botTemplate').value || undefined,
          },
        });
        closeModal();
        toast('Bot project created securely.');
        navigate('telegram');
      } catch (err) { toast(err.message, true); }
    };
  };

  root.querySelectorAll('[data-upload-bot]').forEach(inp => inp.onchange = async () => {
    const fd = new FormData();
    [...inp.files].forEach(f => fd.append('files', f));
    try {
      const res = await api(`/api/telegram/${inp.dataset.uploadBot}/upload`, { method: 'POST', body: fd });
      toast(res.inspection?.tokenConfigNote || 'Bot code uploaded.');
      navigate('telegram');
    } catch (err) { toast(err.message, true); }
  });

  root.querySelectorAll('[data-start-bot]').forEach(b => b.onclick = async () => {
    try { await api(`/api/telegram/${b.dataset.startBot}/start`, { method: 'POST' }); toast('Bot started on worker.'); navigate('telegram'); }
    catch (err) { toast(err.message, true); }
  });
  root.querySelectorAll('[data-stop-bot]').forEach(b => b.onclick = async () => {
    try { await api(`/api/telegram/${b.dataset.stopBot}/stop`, { method: 'POST' }); toast('Bot stopped.'); navigate('telegram'); }
    catch (err) { toast(err.message, true); }
  });
  root.querySelectorAll('[data-restart-bot]').forEach(b => b.onclick = async () => {
    try { await api(`/api/telegram/${b.dataset.restartBot}/restart`, { method: 'POST' }); toast('Bot restarted.'); navigate('telegram'); }
    catch (err) { toast(err.message, true); }
  });
  root.querySelectorAll('[data-logs-bot]').forEach(b => b.onclick = async () => {
    const res = await api(`/api/telegram/${b.dataset.logsBot}/logs`);
    openModal(`<h3 style="margin-top:0;">Bot Runtime Logs</h3><div class="terminal-box">${esc(res.logs || 'No logs yet.')}</div><div class="row mt-2" style="justify-content:flex-end;"><button class="btn" onclick="closeModal()">Close</button></div>`);
  });
  root.querySelectorAll('[data-del-bot]').forEach(b => b.onclick = async () => {
    if (!confirm('Delete this bot and its files?')) return;
    await api(`/api/telegram/${b.dataset.delBot}`, { method: 'DELETE' });
    toast('Bot deleted.');
    navigate('telegram');
  });
}

async function renderApkBuilder(root) {
  const [data, tpls] = await Promise.all([api('/api/apk'), api('/api/apk/templates')]);
  const tc = data.toolchain || {};
  state.projects.apks = data.projects || [];

  root.innerHTML = `
    <div class="page-header reveal">
      <div>
        <h1 class="page-title">${t('apk')}</h1>
        <p class="page-subtitle">Real Gradle + Java + Android SDK build pipeline with live build stages.</p>
      </div>
      <button id="newApkBtn" class="btn btn-primary">New Android APK Project</button>
    </div>

    <div class="glass-card mb-2 reveal">
      <strong>Host Build Toolchain Status:</strong>
      <div class="row mt-1">
        <span class="badge ${tc.hasJava ? 'badge-running' : 'badge-failed'}">Java JDK: ${tc.hasJava ? 'Ready' : 'Missing'}</span>
        <span class="badge ${tc.hasGradle ? 'badge-running' : 'badge-failed'}">Gradle: ${tc.hasGradle ? 'Ready' : 'Missing'}</span>
        <span class="badge ${tc.hasSdk ? 'badge-running' : 'badge-failed'}">Android SDK: ${tc.hasSdk ? 'Ready' : 'Missing'}</span>
      </div>
    </div>

    ${state.projects.apks.length === 0 ? `<div class="glass-card empty-state reveal"><p>No Android APK projects yet. Create one to begin uploading files and building APKs.</p></div>` : `
      <div class="grid-2">
        ${state.projects.apks.map(p => {
          const ap = p.apkProject || {};
          return `
            <div class="glass-card reveal">
              <div class="row between mb-1">
                <strong>${esc(ap.appName || p.name)}</strong>
                <span class="${badgeClass(p.status)}">${esc(ap.buildMode || 'DEBUG')}</span>
              </div>
              <div class="muted mb-1">${esc(ap.packageName)} | v${esc(ap.versionName)} (${ap.versionCode}) | SDK ${ap.minSdk}-${ap.targetSdk}</div>
              <div class="muted mb-2">Files: ${(p.files || []).length} | Missing required: ${p.missingMandatory?.length ? esc(p.missingMandatory.join(', ')) : 'None'}</div>
              <div class="row">
                <label class="btn btn-sm" style="cursor:pointer;">Logo PNG <input type="file" accept="image/png" hidden data-apk-logo="${p.id}" /></label>
                <label class="btn btn-sm" style="cursor:pointer;">Upload Files/ZIP <input type="file" multiple hidden data-apk-upload="${p.id}" /></label>
                <button class="btn btn-primary btn-sm" data-apk-build="${p.id}">Build APK</button>
                ${ap.lastApkPath ? `<a class="btn btn-success btn-sm" href="/api/apk/${p.id}/download">Download APK</a>` : ''}
                <button class="btn btn-danger btn-sm" data-apk-del="${p.id}">Delete</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('newApkBtn').onclick = () => {
    openModal(`
      <h3 style="margin-top:0;">Create Android APK Project</h3>
      <form id="apkForm">
        <div class="field"><label>App Name</label><input id="apkAppName" required placeholder="My Android App" /></div>
        <div class="field"><label>Package Name</label><input id="apkPkg" required placeholder="com.example.myapp" /></div>
        <div class="grid-2" style="gap:10px;">
          <div class="field"><label>Version Name</label><input id="apkVerName" value="1.0.0" /></div>
          <div class="field"><label>Version Code</label><input id="apkVerCode" type="number" value="1" /></div>
          <div class="field"><label>Min SDK</label><input id="apkMinSdk" type="number" value="24" /></div>
          <div class="field"><label>Target SDK</label><input id="apkTargetSdk" type="number" value="34" /></div>
        </div>
        <div class="field"><label>Build Mode</label><select id="apkMode"><option value="DEBUG">Debug Build</option><option value="RELEASE">Release Build</option></select></div>
        <div class="field"><label>Starter Template</label><select id="apkTpl">${tpls.templates.map(tp => `<option value="${tp.id}">${esc(tp.name)}</option>`).join('')}</select></div>
        <div class="row" style="justify-content:flex-end;">
          <button type="button" class="btn" onclick="closeModal()">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Project</button>
        </div>
      </form>
    `);
    document.getElementById('apkForm').onsubmit = async e => {
      e.preventDefault();
      try {
        await api('/api/apk', {
          method: 'POST',
          body: {
            appName: document.getElementById('apkAppName').value,
            packageName: document.getElementById('apkPkg').value,
            versionName: document.getElementById('apkVerName').value,
            versionCode: Number(document.getElementById('apkVerCode').value),
            minSdk: Number(document.getElementById('apkMinSdk').value),
            targetSdk: Number(document.getElementById('apkTargetSdk').value),
            buildMode: document.getElementById('apkMode').value,
            templateId: document.getElementById('apkTpl').value,
          },
        });
        closeModal();
        toast('APK project created.');
        navigate('apk');
      } catch (err) { toast(err.message, true); }
    };
  };

  root.querySelectorAll('[data-apk-logo]').forEach(inp => inp.onchange = async () => {
    const fd = new FormData();
    fd.append('logo', inp.files[0]);
    try {
      const r = await api(`/api/apk/${inp.dataset.apkLogo}/logo`, { method: 'POST', body: fd });
      toast(`Logo uploaded (${r.dimensions.width}x${r.dimensions.height} PNG).`);
    } catch (err) { toast(err.message, true); }
  });

  root.querySelectorAll('[data-apk-upload]').forEach(inp => inp.onchange = async () => {
    const fd = new FormData();
    [...inp.files].forEach(f => fd.append('files', f));
    try { await api(`/api/apk/${inp.dataset.apkUpload}/upload`, { method: 'POST', body: fd }); toast('Android files uploaded.'); navigate('apk'); }
    catch (err) { toast(err.message, true); }
  });

  root.querySelectorAll('[data-apk-build]').forEach(btn => btn.onclick = async () => {
    try {
      const res = await api(`/api/apk/${btn.dataset.apkBuild}/build`, { method: 'POST' });
      openModal(`
        <h3 style="margin-top:0;">Building Android APK</h3>
        <div id="apkStage" class="muted mb-1">Starting...</div>
        <div class="progress-track mb-2"><div id="apkProg" class="progress-fill" style="width:10%"></div></div>
        <div id="apkLogBox" class="terminal-box"></div>
        <div class="row mt-2" style="justify-content:flex-end;"><button class="btn" onclick="closeModal()">Close</button></div>
      `);
      const es = new EventSource(res.streamUrl);
      es.addEventListener('progress', ev => {
        const d = JSON.parse(ev.data);
        document.getElementById('apkStage').textContent = d.stage;
        document.getElementById('apkProg').style.width = `${d.progress}%`;
        const box = document.getElementById('apkLogBox');
        box.textContent += d.line;
        box.scrollTop = box.scrollHeight;
      });
      es.addEventListener('done', ev => {
        const d = JSON.parse(ev.data);
        document.getElementById('apkStage').textContent = d.status;
        document.getElementById('apkProg').style.width = '100%';
        es.close();
        toast(`APK build ${d.status}.`);
      });
    } catch (err) { toast(err.message, true); }
  });

  root.querySelectorAll('[data-apk-del]').forEach(btn => btn.onclick = async () => {
    if (!confirm('Delete this APK project?')) return;
    await api(`/api/apk/${btn.dataset.apkDel}`, { method: 'DELETE' });
    toast('APK project deleted.');
    navigate('apk');
  });
}

async function renderProjects(root) {
  const [w, b, a] = await Promise.all([api('/api/hosting'), api('/api/telegram'), api('/api/apk')]);
  const all = [
    ...(w.websites || []),
    ...(b.bots || []),
    ...(a.projects || []),
  ];
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('projects')}</h1><p class="page-subtitle">Unified view of all hosted services across your account.</p></div></div>
    <div class="glass-card table-wrap reveal">
      ${all.length === 0 ? '<div class="empty-state">No projects created yet.</div>' : `
      <table>
        <thead><tr><th>Name</th><th>Type</th><th>Status</th><th>Storage</th><th>Actions</th></tr></thead>
        <tbody>${all.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.type)}</td><td><span class="${badgeClass(p.status)}">${esc(p.status)}</span></td><td>${fmtBytes(p.storageBytes)}</td><td><button class="btn btn-sm" data-open-fm="${p.id}">Files</button></td></tr>`).join('')}</tbody>
      </table>`}
    </div>
  `;
  root.querySelectorAll('[data-open-fm]').forEach(btn => btn.onclick = () => { state.activeFileProjectId = btn.dataset.openFm; navigate('files'); });
}

async function renderFileManager(root) {
  const [w, b, a] = await Promise.all([api('/api/hosting'), api('/api/telegram'), api('/api/apk')]);
  const all = [...(w.websites || []), ...(b.bots || []), ...(a.projects || [])];
  if (!state.activeFileProjectId && all.length) state.activeFileProjectId = all[0].id;

  const listData = state.activeFileProjectId
    ? await api(`/api/files/${state.activeFileProjectId}/list?path=${encodeURIComponent(state.activeFilePath)}`)
    : { items: [] };

  root.innerHTML = `
    <div class="page-header reveal">
      <div><h1 class="page-title">${t('files')}</h1><p class="page-subtitle">Manage project files and edit source code securely.</p></div>
      <div class="row">
        <select id="fmProjectSel" style="width:auto;min-width:200px;">${all.map(p => `<option value="${p.id}" ${p.id === state.activeFileProjectId ? 'selected' : ''}>${esc(p.name)} (${esc(p.type)})</option>`).join('')}</select>
        <button id="fmNewFileBtn" class="btn btn-sm btn-primary">New File</button>
      </div>
    </div>
    <div class="grid-2">
      <div class="glass-card reveal">
        <div class="row between mb-1"><strong>Files</strong><span class="muted">/${esc(state.activeFilePath)}</span></div>
        ${(listData.items || []).length === 0 ? '<div class="empty-state">No files found.</div>' : listData.items.map(i => `
          <div class="row between" style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
            <span style="cursor:pointer;" data-open-item="${esc(i.path)}" data-is-dir="${i.isDirectory}">${esc(i.name)} <span class="muted">(${i.isDirectory ? 'DIR' : fmtBytes(i.size)})</span></span>
            <button class="btn btn-danger btn-sm" data-del-item="${esc(i.path)}">Delete</button>
          </div>`).join('')}
      </div>
      <div class="glass-card reveal">
        <div class="row between mb-1"><strong id="edTitle">Code Editor</strong><button id="edSaveBtn" class="btn btn-primary btn-sm">Save</button></div>
        <textarea id="codeEditor" class="code-editor" placeholder="Select a file to edit..."></textarea>
      </div>
    </div>
  `;

  document.getElementById('fmProjectSel').onchange = e => { state.activeFileProjectId = e.target.value; state.activeFilePath = ''; navigate('files'); };
  let editingPath = '';
  document.getElementById('codeEditor').oninput = () => { state.editorDirty = true; };
  document.getElementById('edSaveBtn').onclick = async () => {
    if (!editingPath) return;
    try {
      await api(`/api/files/${state.activeFileProjectId}/save`, { method: 'PUT', body: { path: editingPath, content: document.getElementById('codeEditor').value } });
      state.editorDirty = false;
      toast('File saved.');
    } catch (err) { toast(err.message, true); }
  };
  document.getElementById('fmNewFileBtn').onclick = async () => {
    const name = prompt('Enter new filename (e.g. app.js):');
    if (!name || !state.activeFileProjectId) return;
    await api(`/api/files/${state.activeFileProjectId}/create`, { method: 'POST', body: { path: name, content: '' } });
    navigate('files');
  };
  root.querySelectorAll('[data-open-item]').forEach(el => el.onclick = async () => {
    if (el.dataset.isDir === 'true') { state.activeFilePath = el.dataset.openItem; navigate('files'); return; }
    const res = await api(`/api/files/${state.activeFileProjectId}/read?path=${encodeURIComponent(el.dataset.openItem)}`);
    editingPath = res.path;
    document.getElementById('edTitle').textContent = res.path;
    document.getElementById('codeEditor').value = res.content;
    state.editorDirty = false;
  });
  root.querySelectorAll('[data-del-item]').forEach(btn => btn.onclick = async () => {
    if (!confirm('Delete this item?')) return;
    await api(`/api/files/${state.activeFileProjectId}/item?path=${encodeURIComponent(btn.dataset.delItem)}`, { method: 'DELETE' });
    navigate('files');
  });
}

async function renderMonitoring(root) {
  const [mon, ana] = await Promise.all([api('/api/monitoring/websites'), api('/api/monitoring/analytics')]);
  const m = ana.metrics;
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('monitoring')}</h1><p class="page-subtitle">Live HTTP/SSL uptime checks and host resource analytics.</p></div></div>
    <div class="grid-stats">
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Storage Used</span></div><div class="stat-value">${fmtBytes(m.storageUsedBytes)}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Avg Response</span></div><div class="stat-value">${m.avgWebsiteResponseMs !== null ? `${m.avgWebsiteResponseMs}ms` : 'N/A'}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Availability</span></div><div class="stat-value">${m.websiteAvailabilityPct !== null ? `${m.websiteAvailabilityPct}%` : 'N/A'}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Host RAM Used</span></div><div class="stat-value">${m.hostMemUsedPct}%</div></div>
    </div>
    <div class="glass-card reveal">
      <h3 style="margin-top:0;">Website Monitors</h3>
      ${(mon.websites || []).length === 0 ? '<div class="empty-state">No websites to monitor yet.</div>' : mon.websites.map(w => `
        <div class="row between" style="padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
          <div><strong>${esc(w.name)}</strong> <span class="muted">${esc(w.liveUrl || 'Not deployed')}</span></div>
          <div class="row"><span class="muted">Uptime: ${w.uptimePercent !== null ? `${w.uptimePercent}%` : 'Unchecked'}</span><button class="btn btn-sm" data-check-site="${w.projectId}">Check Now</button></div>
        </div>`).join('')}
    </div>
  `;
  root.querySelectorAll('[data-check-site]').forEach(btn => btn.onclick = async () => {
    try { const r = await api(`/api/monitoring/websites/${btn.dataset.checkSite}/check`, { method: 'POST' }); toast(`Check complete: HTTP ${r.check.httpStatus || 'ERR'} (${r.check.responseTimeMs}ms)`); navigate('monitoring'); }
    catch (err) { toast(err.message, true); }
  });
}

async function renderTerminal(root) {
  const data = await api('/api/monitoring/logs');
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('terminal')}</h1><p class="page-subtitle">Filtered deployment and build logs with automatic secret redaction.</p></div></div>
    <div class="glass-card reveal">
      ${(data.logs || []).length === 0 ? '<div class="empty-state">No logs recorded yet.</div>' : data.logs.map(l => `
        <div class="mb-2">
          <div class="row between mb-1"><strong>[${esc(l.source)}] ${esc(l.stage)}</strong><span class="${l.severity === 'ERROR' ? 'badge badge-failed' : 'badge badge-running'}">${esc(l.severity)}</span></div>
          <div class="terminal-box">${esc(l.text)}</div>
        </div>`).join('')}
    </div>
  `;
}

async function renderNotifications(root) {
  const data = await api('/api/notifications');
  state.unreadCount = data.unreadCount || 0;
  root.innerHTML = `
    <div class="page-header reveal">
      <div><h1 class="page-title">${t('notifications')}</h1></div>
      <button id="markAllReadBtn" class="btn btn-sm btn-primary">Mark All Read</button>
    </div>
    <div class="glass-card reveal">
      ${(data.notifications || []).length === 0 ? '<div class="empty-state">You are all caught up.</div>' : data.notifications.map(n => `
        <div class="row between" style="padding:12px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
          <div><strong>${esc(n.title)}</strong><div class="muted">${esc(n.message)}</div></div>
          <button class="btn btn-danger btn-sm" data-del-notif="${n.id}">Delete</button>
        </div>`).join('')}
    </div>
  `;
  document.getElementById('markAllReadBtn').onclick = async () => { await api('/api/notifications/read-all', { method: 'POST' }); navigate('notifications'); };
  root.querySelectorAll('[data-del-notif]').forEach(btn => btn.onclick = async () => { await api(`/api/notifications/${btn.dataset.delNotif}`, { method: 'DELETE' }); navigate('notifications'); });
}

async function renderBackups(root) {
  const [b, w, tb] = await Promise.all([api('/api/backups'), api('/api/hosting'), api('/api/telegram')]);
  const projs = [...(w.websites || []), ...(tb.bots || [])];
  root.innerHTML = `
    <div class="page-header reveal">
      <div><h1 class="page-title">${t('backups')}</h1><p class="page-subtitle">AES-256-GCM encrypted source backups excluding plaintext credentials.</p></div>
      <button id="newBackupBtn" class="btn btn-primary">Create Backup</button>
    </div>
    <div class="glass-card reveal">
      ${(b.backups || []).length === 0 ? '<div class="empty-state">No backups created yet.</div>' : b.backups.map(bk => `
        <div class="row between" style="padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
          <div><strong>${esc(bk.label)}</strong> <span class="muted">(${esc(bk.project?.name || '')}, ${fmtBytes(bk.sizeBytes)})</span></div>
          <div class="row">
            <a class="btn btn-sm" href="/api/backups/${bk.id}/download">Download</a>
            <button class="btn btn-sm" data-restore-bk="${bk.id}">Restore</button>
            <button class="btn btn-danger btn-sm" data-del-bk="${bk.id}">Delete</button>
          </div>
        </div>`).join('')}
    </div>
  `;
  document.getElementById('newBackupBtn').onclick = async () => {
    if (!projs.length) return toast('Create a project first.', true);
    try { await api(`/api/backups/${projs[0].id}`, { method: 'POST', body: {} }); toast('Encrypted backup created.'); navigate('backups'); }
    catch (err) { toast(err.message, true); }
  };
  root.querySelectorAll('[data-restore-bk]').forEach(btn => btn.onclick = async () => {
    await api(`/api/backups/${btn.dataset.restoreBk}/restore`, { method: 'POST' }); toast('Project restored.');
  });
  root.querySelectorAll('[data-del-bk]').forEach(btn => btn.onclick = async () => {
    await api(`/api/backups/${btn.dataset.delBk}`, { method: 'DELETE' }); navigate('backups');
  });
}

async function renderTemplates(root) {
  const [w, b, a] = await Promise.all([api('/api/hosting/templates'), api('/api/telegram/templates'), api('/api/apk/templates')]);
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('templates')}</h1><p class="page-subtitle">Ready-to-use starters for websites, Python bots, and Android apps.</p></div></div>
    <div class="grid-3">
      ${[...w.templates.map(x => ({ ...x, cat: 'Website' })), ...b.templates.map(x => ({ ...x, cat: 'Telegram Bot' })), ...a.templates.map(x => ({ ...x, cat: 'Android APK' }))].map(tp => `
        <div class="glass-card reveal"><span class="badge badge-running mb-1">${tp.cat}</span><h3 style="margin:6px 0;">${esc(tp.name)}</h3><p class="muted">${esc(tp.description)}</p></div>
      `).join('')}
    </div>
  `;
}

async function renderApiWebhooks(root) {
  const [keys, hooks] = await Promise.all([api('/api/account/api-keys'), api('/api/notifications/webhooks/list')]);
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('api')}</h1><p class="page-subtitle">Hashed API keys and HMAC-SHA256 signed event webhooks.</p></div></div>
    <div class="grid-2">
      <div class="glass-card reveal">
        <div class="row between mb-2"><h3 style="margin:0;">API Keys</h3><button id="genKeyBtn" class="btn btn-primary btn-sm">Generate Key</button></div>
        ${(keys.apiKeys || []).map(k => `<div class="row between" style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><span><strong>${esc(k.name)}</strong> (${esc(k.keyPrefix)}...)</span><button class="btn btn-danger btn-sm" data-rev-key="${k.id}">Revoke</button></div>`).join('') || '<div class="empty-state">No API keys.</div>'}
      </div>
      <div class="glass-card reveal">
        <div class="row between mb-2"><h3 style="margin:0;">Webhooks</h3><button id="addHookBtn" class="btn btn-primary btn-sm">Add Webhook</button></div>
        ${(hooks.webhooks || []).map(h => `<div class="row between" style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><span>${esc(h.url)}</span><button class="btn btn-danger btn-sm" data-del-hook="${h.id}">Delete</button></div>`).join('') || '<div class="empty-state">No webhooks configured.</div>'}
      </div>
    </div>
  `;
  document.getElementById('genKeyBtn').onclick = async () => {
    const name = prompt('API key label:');
    if (!name) return;
    const res = await api('/api/account/api-keys', { method: 'POST', body: { name } });
    openModal(`<h3 style="margin-top:0;">Save Your API Key</h3><p class="muted">${esc(res.warning)}</p><div class="terminal-box">${esc(res.secret)}</div><div class="row mt-2" style="justify-content:flex-end;"><button class="btn btn-primary" onclick="closeModal();navigate('api')">Done</button></div>`);
  };
  document.getElementById('addHookBtn').onclick = async () => {
    const url = prompt('Public HTTPS webhook URL:');
    if (!url) return;
    try { await api('/api/notifications/webhooks', { method: 'POST', body: { url, events: ['website.deploy.success', 'apk.build.success'] } }); navigate('api'); }
    catch (err) { toast(err.message, true); }
  };
  root.querySelectorAll('[data-rev-key]').forEach(b => b.onclick = async () => { await api(`/api/account/api-keys/${b.dataset.revKey}`, { method: 'DELETE' }); navigate('api'); });
  root.querySelectorAll('[data-del-hook]').forEach(b => b.onclick = async () => { await api(`/api/notifications/webhooks/${b.dataset.delHook}`, { method: 'DELETE' }); navigate('api'); });
}

async function renderBilling(root) {
  const [plans, sub] = await Promise.all([api('/api/billing/plans'), api('/api/billing/subscription')]);
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('billing')}</h1><p class="page-subtitle">${esc(plans.notice || 'Manage your subscription plan.')}</p></div></div>
    <div class="grid-stats">
      ${plans.plans.map(p => `
        <div class="glass-card reveal">
          <h3 style="margin-top:0;">${esc(p.name)} — $${p.priceUsd}/mo</h3>
          <ul class="muted" style="padding-left:18px;">${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
          <button class="btn ${sub.subscription?.plan === p.id ? 'btn-success' : 'btn-primary'} btn-sm mt-1" data-plan="${p.id}">${sub.subscription?.plan === p.id ? 'Current Plan' : 'Select'}</button>
        </div>`).join('')}
    </div>
  `;
  root.querySelectorAll('[data-plan]').forEach(b => b.onclick = async () => {
    try { await api('/api/billing/change-plan', { method: 'POST', body: { plan: b.dataset.plan } }); toast('Plan updated.'); navigate('billing'); }
    catch (err) { toast(err.message, true); }
  });
}

async function renderSupport(root) {
  const [art, tks] = await Promise.all([api('/api/support/articles'), api('/api/support/tickets')]);
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('support')}</h1></div><button id="newTicketBtn" class="btn btn-primary">New Ticket</button></div>
    <div class="grid-2">
      <div class="glass-card reveal"><h3 style="margin-top:0;">Help Articles</h3>${art.articles.map(a => `<div class="mb-2"><strong>${esc(a.title)}</strong><div class="muted">${esc(a.content)}</div></div>`).join('')}</div>
      <div class="glass-card reveal"><h3 style="margin-top:0;">Support Tickets</h3>${(tks.tickets || []).map(tk => `<div class="row between" style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><span>${esc(tk.subject)}</span><span class="badge badge-building">${esc(tk.status)}</span></div>`).join('') || '<div class="empty-state">No tickets yet.</div>'}</div>
    </div>
  `;
  document.getElementById('newTicketBtn').onclick = () => {
    openModal(`<h3 style="margin-top:0;">Open Support Ticket</h3><form id="tkForm"><div class="field"><label>Subject</label><input id="tkSub" required /></div><div class="field"><label>Message</label><textarea id="tkBody" required rows="4"></textarea></div><div class="row" style="justify-content:flex-end;"><button type="button" class="btn" onclick="closeModal()">Cancel</button><button type="submit" class="btn btn-primary">Submit</button></div></form>`);
    document.getElementById('tkForm').onsubmit = async e => {
      e.preventDefault();
      try { await api('/api/support/tickets', { method: 'POST', body: { subject: document.getElementById('tkSub').value, body: document.getElementById('tkBody').value } }); closeModal(); toast('Ticket submitted.'); navigate('support'); }
      catch (err) { toast(err.message, true); }
    };
  };
}

async function renderSettings(root) {
  const [me, sessions] = await Promise.all([api('/api/auth/me'), api('/api/account/sessions')]);
  const u = me.user;
  root.innerHTML = `
    <div class="page-header reveal"><div><h1 class="page-title">${t('settings')}</h1><p class="page-subtitle">Personalize OS 28 Mega Glass, language (EN/BN), performance mode, and active device sessions.</p></div></div>
    <div class="grid-2">
      <div class="glass-card reveal">
        <h3 style="margin-top:0;">Preferences</h3>
        <form id="prefForm">
          <div class="field"><label>Full Name</label><input id="pfName" value="${esc(u.fullName || '')}" /></div>
          <div class="field"><label>Theme</label><select id="pfTheme"><option value="dark" ${u.theme === 'dark' ? 'selected' : ''}>Dark Mode</option><option value="light" ${u.theme === 'light' ? 'selected' : ''}>Light Mode</option><option value="auto" ${u.theme === 'auto' ? 'selected' : ''}>Auto</option></select></div>
          <div class="field"><label>Language</label><select id="pfLang"><option value="en" ${u.language === 'en' ? 'selected' : ''}>English</option><option value="bn" ${u.language === 'bn' ? 'selected' : ''}>বাংলা (Bangla)</option></select></div>
          <div class="field"><label>Performance Mode</label><select id="pfPerf"><option value="high" ${u.performanceMode === 'high' ? 'selected' : ''}>High Quality</option><option value="balanced" ${u.performanceMode === 'balanced' ? 'selected' : ''}>Balanced</option><option value="lite" ${u.performanceMode === 'lite' ? 'selected' : ''}>Lite (Low-end Android)</option></select></div>
          <div class="field"><label>Accent Color</label><input id="pfAccent" type="color" value="${esc(u.accentColor || '#38bdf8')}" style="height:44px;" /></div>
          <button type="submit" class="btn btn-primary">Save Preferences</button>
        </form>
      </div>
      <div class="glass-card reveal">
        <h3 style="margin-top:0;">Active Device Sessions</h3>
        ${(sessions.sessions || []).map(s => `<div class="row between" style="padding:9px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><div><strong>${esc(s.deviceLabel || 'Device')}</strong> ${s.isCurrent ? '<span class="badge badge-running">Current</span>' : ''}<div class="muted">${esc(s.ipAddress || '')}</div></div>${!s.isCurrent ? `<button class="btn btn-danger btn-sm" data-rev-sess="${s.id}">Revoke</button>` : ''}</div>`).join('')}
      </div>
    </div>
  `;
  document.getElementById('prefForm').onsubmit = async e => {
    e.preventDefault();
    const res = await api('/api/account/settings', {
      method: 'PATCH',
      body: {
        fullName: document.getElementById('pfName').value,
        theme: document.getElementById('pfTheme').value,
        language: document.getElementById('pfLang').value,
        performanceMode: document.getElementById('pfPerf').value,
        accentColor: document.getElementById('pfAccent').value,
      },
    });
    state.user = res.user;
    applyPreferences(state.user);
    toast('Preferences saved.');
    navigate('settings');
  };
  root.querySelectorAll('[data-rev-sess]').forEach(b => b.onclick = async () => { await api(`/api/account/sessions/${b.dataset.revSess}`, { method: 'DELETE' }); navigate('settings'); });
}

async function renderAdmin(root) {
  const status = await api('/api/admin/status');
  if (!status.configured) {
    root.innerHTML = `
      <div class="glass-card admin-gate-card reveal">
        <h2 style="margin-top:0;">Admin Configuration Required</h2>
        <p class="muted">${esc(status.message)}</p>
        <div class="terminal-box mt-2">ADMIN_USERNAME=your_admin
ADMIN_PASSWORD=your_strong_password
ADMIN_EMAIL=admin@yourdomain.com
ADMIN_SESSION_SECRET=random_64_char_secret</div>
      </div>
    `;
    return;
  }

  let authenticated = false;
  try {
    await api('/api/admin/me');
    authenticated = true;
  } catch {
    authenticated = false;
  }

  if (!authenticated) {
    root.innerHTML = `
      <div class="glass-card admin-gate-card reveal">
        <h2 style="margin-top:0;">Administrator Sign In</h2>
        <p class="muted mb-2">Authenticate using server environment credentials (separate from standard user accounts).</p>
        <form id="adminLoginForm">
          <div class="field"><label>Admin Username or Email</label><input id="admUser" required autocomplete="username" /></div>
          <div class="field"><label>Admin Password</label><input id="admPass" type="password" required autocomplete="current-password" /></div>
          <button type="submit" class="btn btn-primary" style="width:100%;">Unlock Admin Panel</button>
        </form>
        <p id="admErr" class="muted mt-2" style="color:#f87171;"></p>
      </div>
    `;
    document.getElementById('adminLoginForm').onsubmit = async e => {
      e.preventDefault();
      document.getElementById('admErr').textContent = '';
      try {
        await api('/api/admin/login', {
          method: 'POST',
          body: {
            identifier: document.getElementById('admUser').value.trim(),
            password: document.getElementById('admPass').value,
          },
        });
        toast('Administrator session unlocked.');
        navigate('admin');
      } catch (err) {
        document.getElementById('admErr').textContent = err.message;
      }
    };
    return;
  }

  const [ov, users, audit] = await Promise.all([
    api('/api/admin/overview'),
    api('/api/admin/users'),
    api('/api/admin/audit-logs'),
  ]);
  const s = ov.stats;
  root.innerHTML = `
    <div class="page-header reveal">
      <div>
        <h1 class="page-title">${t('admin')}</h1>
        <p class="page-subtitle">Environment-secured administrator control center. Bot limit/user: <strong>${s.botLimitPerUser}</strong></p>
      </div>
      <div class="row">
        <button id="admLimitBtn" class="btn btn-sm">Set Bot Limit</button>
        <button id="admLogoutBtn" class="btn btn-danger btn-sm">Lock Admin Panel</button>
      </div>
    </div>
    <div class="grid-stats">
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Total Users</span></div><div class="stat-value">${s.totalUsers}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Websites</span></div><div class="stat-value">${s.totalWebsites}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Running Bots</span></div><div class="stat-value">${s.runningBots} / ${s.totalBots}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>APK Builds (OK/Fail)</span></div><div class="stat-value">${s.successfulBuilds}/${s.failedBuilds}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>DB Health</span></div><div class="stat-value">${ov.health.database.healthy ? 'OK' : 'ERR'}</div></div>
      <div class="glass-card stat-card reveal"><div class="stat-top"><span>Bot Worker</span></div><div class="stat-value">${esc(ov.health.botWorker.status)}</div></div>
    </div>
    <div class="glass-card table-wrap reveal mb-2">
      <h3 style="margin-top:0;">Users</h3>
      <table><thead><tr><th>User</th><th>Email</th><th>Role</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${(users.users || []).map(u => `<tr><td>${esc(u.username)}</td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${esc(u.status)}</td><td><button class="btn btn-sm" data-toggle-user="${u.id}" data-cur="${u.status}">${u.status === 'ACTIVE' ? 'Suspend' : 'Restore'}</button></td></tr>`).join('')}</tbody></table>
    </div>
    <div class="glass-card table-wrap reveal">
      <h3 style="margin-top:0;">Recent Audit Logs</h3>
      <table><thead><tr><th>Action</th><th>IP</th><th>Time</th></tr></thead>
      <tbody>${(audit.logs || []).slice(0, 20).map(l => `<tr><td>${esc(l.action)}</td><td>${esc(l.ipAddress || '-')}</td><td>${new Date(l.createdAt).toLocaleString()}</td></tr>`).join('')}</tbody></table>
    </div>
  `;
  document.getElementById('admLogoutBtn').onclick = async () => {
    await api('/api/admin/logout', { method: 'POST' });
    toast('Admin panel locked.');
    navigate('admin');
  };
  document.getElementById('admLimitBtn').onclick = async () => {
    const val = prompt('Set BOT_LIMIT_PER_USER (1-100):', String(s.botLimitPerUser || 10));
    if (!val) return;
    await api('/api/admin/limits', { method: 'POST', body: { botLimitPerUser: Number(val) } });
    toast('Bot limit updated.');
    navigate('admin');
  };
  root.querySelectorAll('[data-toggle-user]').forEach(b => b.onclick = async () => {
    const next = b.dataset.cur === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    await api(`/api/admin/users/${b.dataset.toggleUser}/status`, { method: 'PATCH', body: { status: next } });
    navigate('admin');
  });
}

// Auth bindings
document.querySelectorAll('[data-auth-tab]').forEach(tab => {
  tab.onclick = () => {
    document.querySelectorAll('[data-auth-tab]').forEach(x => x.classList.remove('active'));
    tab.classList.add('active');
    const isLogin = tab.dataset.authTab === 'login';
    document.getElementById('loginForm').classList.toggle('hidden', !isLogin);
    document.getElementById('registerForm').classList.toggle('hidden', isLogin);
  };
});

document.getElementById('loginForm').onsubmit = async e => {
  e.preventDefault();
  document.getElementById('authError').textContent = '';
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: {
        identifier: document.getElementById('loginIdentifier').value,
        password: document.getElementById('loginPassword').value,
        rememberMe: document.getElementById('loginRemember').checked,
      },
    });
    state.user = res.user;
    state.csrfToken = res.csrfToken;
    enterApp();
  } catch (err) {
    document.getElementById('authError').textContent = err.message;
  }
};

document.getElementById('registerForm').onsubmit = async e => {
  e.preventDefault();
  document.getElementById('authError').textContent = '';
  try {
    const res = await api('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: document.getElementById('regName').value.trim(),
        username: document.getElementById('regUsername').value.trim(),
        email: document.getElementById('regEmail').value.trim(),
        password: document.getElementById('regPassword').value,
        confirmPassword: document.getElementById('regConfirmPassword').value,
      },
    });
    state.user = res.user;
    state.csrfToken = res.csrfToken;
    enterApp();
  } catch (err) {
    document.getElementById('authError').textContent = err.message;
  }
};


document.getElementById('forgotBtn').onclick = () => {
  openModal(`
    <h3 style="margin-top:0;">Reset Your Password</h3>
    <p class="muted mb-2">Enter your registered email address to request a password reset token.</p>
    <form id="forgotForm">
      <div class="field"><label>Email Address</label><input id="fpEmail" type="email" required placeholder="you@example.com" /></div>
      <div class="row" style="justify-content:flex-end;">
        <button type="button" class="btn" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Send Reset Instructions</button>
      </div>
    </form>
    <div id="fpResult" class="muted mt-2"></div>
    <hr style="border:0;border-top:1px solid var(--glass-border);margin:18px 0;" />
    <h4 style="margin:0 0 10px;">Already have a reset token?</h4>
    <form id="resetForm">
      <div class="field"><label>Reset Token</label><input id="rpToken" required placeholder="Paste reset token" /></div>
      <div class="field"><label>New Password (min 8 chars)</label><input id="rpPass" type="password" required minlength="8" /></div>
      <button type="submit" class="btn btn-success" style="width:100%;">Update Password</button>
    </form>
  `);
  document.getElementById('forgotForm').onsubmit = async e => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/forgot-password', { method: 'POST', body: { email: document.getElementById('fpEmail').value.trim() } });
      document.getElementById('fpResult').textContent = res.devResetToken
        ? `${res.message} (Dev token: ${res.devResetToken})`
        : res.message;
    } catch (err) { toast(err.message, true); }
  };
  document.getElementById('resetForm').onsubmit = async e => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/reset-password', { method: 'POST', body: { token: document.getElementById('rpToken').value.trim(), password: document.getElementById('rpPass').value } });
      closeModal();
      toast(res.message || 'Password updated.');
    } catch (err) { toast(err.message, true); }
  };
};

document.getElementById('logoutBtn').onclick = async () => {
  await api('/api/auth/logout', { method: 'POST' });
  state.user = null;
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('authScreen').classList.remove('hidden');
};

document.getElementById('mobileMenuBtn').onclick = () => document.getElementById('sidebar').classList.toggle('open');
document.getElementById('themeToggleBtn').onclick = () => document.body.classList.toggle('theme-light');
document.getElementById('notifTopBtn').onclick = () => navigate('notifications');
document.getElementById('globalSearchBtn').onclick = () => {
  openModal(`<h3 style="margin-top:0;">Global Search</h3><input id="gsInput" placeholder="Search projects or notifications..." /><div id="gsResults" class="mt-2"></div>`);
  document.getElementById('gsInput').oninput = async e => {
    const q = e.target.value.trim();
    if (!q) return;
    const res = await api(`/api/account/search?q=${encodeURIComponent(q)}`);
    document.getElementById('gsResults').innerHTML = (res.projects || []).map(p => `<div style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><strong>${esc(p.name)}</strong> <span class="muted">(${esc(p.type)})</span></div>`).join('') || '<div class="muted">No matches.</div>';
  };
};

async function enterApp() {
  applyPreferences(state.user);
  document.getElementById('userChipName').textContent = state.user.username;
  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  await loadAnnouncements();
  await navigate('dashboard');
}

async function boot() {
  try {
    const csrf = await api('/api/auth/csrf');
    state.csrfToken = csrf.csrfToken;
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.csrfToken = me.csrfToken || state.csrfToken;
    await enterApp();
  } catch {
    document.getElementById('authScreen').classList.remove('hidden');
  } finally {
    setTimeout(() => document.getElementById('bootLoader').classList.add('hidden'), 320);
  }
}

boot();
