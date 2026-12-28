'use strict';

const fs = require('fs');
const path = require('path');
const { DIRS, getPrisma } = require('./database');
const { getDirSizeBytes, redactSecrets, buildErrorPayload } = require('./security');
const { createNotification, dispatchWebhooks } = require('./notifications');

// Live SSE subscribers keyed by jobId or userId
const sseClients = new Map();

function addSseClient(channel, res) {
  if (!sseClients.has(channel)) sseClients.set(channel, new Set());
  sseClients.get(channel).add(res);
  res.on('close', () => {
    const set = sseClients.get(channel);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(channel);
    }
  });
}

function broadcastEvent(channel, eventName, data) {
  const set = sseClients.get(channel);
  if (!set) return;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch {
      // client disconnected
    }
  }
}

// Render API v1 helpers (official documented endpoints)
async function renderApiRequest(apiKey, method, endpoint, body = null) {
  if (!apiKey) {
    throw new Error('Render API key is required. Configure RENDER_API_KEY in environment or pass it securely.');
  }
  const url = `https://api.render.com/v1${endpoint}`;
  const resp = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!resp.ok) {
    const detail = json?.message || json?.raw || `HTTP ${resp.status}`;
    const err = new Error(`Render API error: ${redactSecrets(detail)}`);
    err.status = resp.status;
    throw err;
  }
  return json;
}

// ClaudeHoster adapter - strictly honest, never invents endpoints
async function claudeHosterRequest(method, endpoint, body = null) {
  const baseUrl = (process.env.CLAUDEHOSTER_API_URL || '').trim().replace(/\/+$/, '');
  const apiKey = (process.env.CLAUDEHOSTER_API_KEY || '').trim();
  if (!baseUrl || !apiKey) {
    const err = new Error(
      'ClaudeHoster does not provide a built-in public API endpoint. Set CLAUDEHOSTER_API_URL and CLAUDEHOSTER_API_KEY to enable it, or deploy via Render / Local Static Hosting.'
    );
    err.code = 'PROVIDER_NOT_CONFIGURED';
    err.status = 501;
    throw err;
  }
  const url = `${baseUrl}${endpoint}`;
  const resp = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) {
    const text = await resp.text();
    const err = new Error(`ClaudeHoster API error (HTTP ${resp.status}): ${redactSecrets(text).slice(0, 200)}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json().catch(() => ({ ok: true }));
}

async function appendJobLog(jobId, line, progress, stage, channel) {
  const cleanLine = `[${new Date().toISOString()}] ${redactSecrets(line)}`;
  const db = getPrisma();
  const job = await db.deploymentJob.findUnique({ where: { id: jobId }, select: { logs: true } });
  const logs = job ? `${job.logs}${cleanLine}\n` : `${cleanLine}\n`;
  await db.deploymentJob.update({
    where: { id: jobId },
    data: {
      logs,
      ...(typeof progress === 'number' ? { progress } : {}),
      ...(stage ? { stage } : {}),
    },
  });
  broadcastEvent(channel || `deploy:${jobId}`, 'progress', {
    jobId,
    line: cleanLine,
    progress,
    stage,
  });
}

async function executeWebsiteDeployment({ project, website, userId, renderApiKey = null, repoUrl = null }) {
  const db = getPrisma();
  const job = await db.deploymentJob.create({
    data: {
      projectId: project.id,
      userId,
      provider: website.provider,
      status: 'DEPLOYING',
      progress: 5,
      stage: 'Initializing deployment',
      logs: '',
    },
  });

  await db.project.update({ where: { id: project.id }, data: { status: 'DEPLOYING' } });
  await db.website.update({ where: { id: website.id }, data: { status: 'DEPLOYING' } });

  try {
    const siteDir = path.join(DIRS.sites, project.slug);
    fs.mkdirSync(siteDir, { recursive: true });

    await appendJobLog(job.id, `Starting ${website.provider} deployment for "${project.name}"`, 15, 'Validating project files');

    if (website.provider === 'LOCAL_STATIC') {
      const files = fs.readdirSync(siteDir);
      if (files.length === 0) {
        throw new Error('No files uploaded to this website project yet. Upload HTML/CSS/JS files or a ZIP archive first.');
      }
      await appendJobLog(job.id, `Found ${files.length} root item(s) in project directory.`, 45, 'Checking static assets');
      const hasIndex = fs.existsSync(path.join(siteDir, 'index.html'));
      if (!hasIndex) {
        await appendJobLog(job.id, 'Warning: index.html not found in project root.', 55, 'Checking entry point');
      }
      const sizeBytes = getDirSizeBytes(siteDir);
      const baseAppUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
      const liveUrl = baseAppUrl ? `${baseAppUrl}/sites/${project.slug}/` : `/sites/${project.slug}/`;

      await appendJobLog(job.id, `Site size: ${(sizeBytes / 1024).toFixed(1)} KB. Publishing to ${liveUrl}`, 85, 'Publishing site');

      await db.project.update({
        where: { id: project.id },
        data: { status: 'RUNNING', storageBytes: BigInt(sizeBytes) },
      });
      await db.website.update({
        where: { id: website.id },
        data: { status: 'RUNNING', liveUrl, lastDeployedAt: new Date() },
      });
      await db.deploymentJob.update({
        where: { id: job.id },
        data: { status: 'RUNNING', progress: 100, stage: 'Deployed', deployedUrl: liveUrl, finishedAt: new Date() },
      });
      await appendJobLog(job.id, 'Deployment completed successfully.', 100, 'Deployed');

      await createNotification({
        userId,
        type: 'DEPLOY_SUCCESS',
        title: `Website Deployed: ${project.name}`,
        message: `Live URL: ${liveUrl}`,
        projectId: project.id,
      });
      dispatchWebhooks(userId, 'website.deploy.success', { projectId: project.id, liveUrl });
      return { jobId: job.id, status: 'RUNNING', liveUrl };
    }

    if (website.provider === 'RENDER') {
      const apiKey = renderApiKey || process.env.RENDER_API_KEY || '';
      if (!apiKey) {
        throw new Error('Render API key is missing. Connect your Render API key to deploy to Render.');
      }
      await appendJobLog(job.id, 'Connecting to Render API v1...', 30, 'Authenticating with Render');

      let serviceId = website.providerServiceId;
      let liveUrl = website.liveUrl;

      if (serviceId) {
        await appendJobLog(job.id, `Triggering redeploy for Render service ${serviceId}...`, 60, 'Triggering Render deploy');
        await renderApiRequest(apiKey, 'POST', `/services/${encodeURIComponent(serviceId)}/deploys`, {});
      } else {
        if (!repoUrl) {
          throw new Error(
            'Render API v1 requires a connected Git repository URL to create a new service. Provide repoUrl or use Local Static Hosting for direct ZIP uploads.'
          );
        }
        const ownerId = process.env.RENDER_OWNER_ID || '';
        const serviceName = website.desiredName || project.slug;
        await appendJobLog(job.id, `Creating Render service "${serviceName}"...`, 55, 'Creating Render service');
        const payload = {
          type: website.framework === 'node' ? 'web_service' : 'static_site',
          name: serviceName,
          ownerId: ownerId || undefined,
          repo: repoUrl,
          autoDeploy: 'yes',
        };
        const created = await renderApiRequest(apiKey, 'POST', '/services', payload);
        serviceId = created?.service?.id || created?.id || null;
        liveUrl = created?.service?.serviceDetails?.url || created?.serviceDetails?.url || null;
      }

      await appendJobLog(job.id, `Render accepted deployment. Service ID: ${serviceId || 'pending'}`, 90, 'Waiting for Render');
      await db.website.update({
        where: { id: website.id },
        data: {
          status: 'RUNNING',
          providerServiceId: serviceId,
          liveUrl: liveUrl || null,
          lastDeployedAt: new Date(),
        },
      });
      await db.project.update({ where: { id: project.id }, data: { status: 'RUNNING' } });
      await db.deploymentJob.update({
        where: { id: job.id },
        data: { status: 'RUNNING', progress: 100, stage: 'Triggered on Render', deployedUrl: liveUrl, finishedAt: new Date() },
      });

      await createNotification({
        userId,
        type: 'DEPLOY_SUCCESS',
        title: `Render Deployment Triggered: ${project.name}`,
        message: liveUrl ? `Service URL: ${liveUrl}` : 'Check Render logs for final live URL.',
        projectId: project.id,
      });
      dispatchWebhooks(userId, 'website.deploy.success', { projectId: project.id, liveUrl, serviceId });
      return { jobId: job.id, status: 'RUNNING', liveUrl, serviceId };
    }

    if (website.provider === 'CLAUDEHOSTER') {
      await appendJobLog(job.id, 'Checking ClaudeHoster provider configuration...', 30, 'Contacting ClaudeHoster');
      const result = await claudeHosterRequest('POST', '/deployments', {
        name: website.desiredName || project.slug,
        framework: website.framework,
      });
      const liveUrl = result?.url || null;
      await db.website.update({
        where: { id: website.id },
        data: { status: 'RUNNING', liveUrl, lastDeployedAt: new Date() },
      });
      await db.project.update({ where: { id: project.id }, data: { status: 'RUNNING' } });
      await db.deploymentJob.update({
        where: { id: job.id },
        data: { status: 'RUNNING', progress: 100, stage: 'Deployed', deployedUrl: liveUrl, finishedAt: new Date() },
      });
      return { jobId: job.id, status: 'RUNNING', liveUrl };
    }

    throw new Error(`Unsupported hosting provider: ${website.provider}`);
  } catch (err) {
    const errPayload = buildErrorPayload('Deployment failed', err.message, { projectId: project.id });
    await appendJobLog(job.id, `ERROR (${errPayload.errorId}): ${err.message}`, 100, 'Failed');
    await db.deploymentJob.update({
      where: { id: job.id },
      data: {
        status: 'FAILED',
        progress: 100,
        stage: 'Failed',
        errorId: errPayload.errorId,
        errorMessage: err.message,
        finishedAt: new Date(),
      },
    });
    await db.website.update({ where: { id: website.id }, data: { status: 'FAILED' } });
    await db.project.update({ where: { id: project.id }, data: { status: 'FAILED' } });

    await createNotification({
      userId,
      type: 'DEPLOY_FAILURE',
      title: `Deployment Failed: ${project.name}`,
      message: `${err.message} (${errPayload.errorId})`,
      projectId: project.id,
    });
    dispatchWebhooks(userId, 'website.deploy.failure', { projectId: project.id, errorId: errPayload.errorId, error: err.message });
    return { jobId: job.id, status: 'FAILED', error: errPayload };
  }
}

module.exports = {
  addSseClient,
  broadcastEvent,
  renderApiRequest,
  claudeHosterRequest,
  executeWebsiteDeployment,
};
