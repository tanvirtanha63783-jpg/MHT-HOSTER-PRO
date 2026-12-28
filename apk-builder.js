'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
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
  redactSecrets,
  buildErrorPayload,
} = require('./security');
const { addSseClient, broadcastEvent } = require('./deployment');
const { createNotification, dispatchWebhooks } = require('./notifications');

const router = express.Router();
router.use(requireAuth);

const activeBuilds = new Map();

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, DIRS.uploads),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${sanitizeFilename(file.originalname)}`),
  }),
  limits: { fileSize: 80 * 1024 * 1024 },
});

const APK_TEMPLATES = [
  { id: 'basic-android', name: 'Basic Android App', description: 'Standard Java AppCompat activity template.' },
  { id: 'webview-app', name: 'WebView App', description: 'Wrap any website URL inside a native Android WebView.' },
  { id: 'login-app', name: 'Login App', description: 'Material login screen starter layout.' },
  { id: 'blank-java', name: 'Blank Java Project', description: 'Minimal AndroidManifest + MainActivity.java.' },
];

const MANDATORY_FILES = ['AndroidManifest.xml', 'MainActivity.java'];

const createApkSchema = z.object({
  appName: z.string().min(2).max(60),
  packageName: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, 'Use valid reverse-domain package name (e.g. com.example.myapp)'),
  versionName: z.string().min(1).max(24).default('1.0.0'),
  versionCode: z.coerce.number().int().min(1).default(1),
  description: z.string().max(400).optional(),
  minSdk: z.coerce.number().int().min(19).max(34).default(24),
  targetSdk: z.coerce.number().int().min(24).max(35).default(34),
  buildMode: z.enum(['DEBUG', 'RELEASE']).default('DEBUG'),
  permissions: z.array(z.string()).optional(),
  templateId: z.string().optional(),
});

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height, format: 'PNG' };
}

function checkAndroidToolchain() {
  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
  const hasJava = (() => {
    try {
      execFileSync('javac', ['-version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  const gradleCmd = process.env.GRADLE_CMD || 'gradle';
  const hasGradle = (() => {
    try {
      execFileSync(gradleCmd, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  const hasSdk = Boolean(androidHome && fs.existsSync(androidHome));
  return { hasJava, hasGradle, hasSdk, androidHome, gradleCmd };
}

function listProjectFilesRecursive(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listProjectFilesRecursive(full, base));
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      results.push({
        name: entry.name,
        path: path.relative(base, full).replace(/\\/g, '/'),
        size: stat.size,
        type: path.extname(entry.name).replace('.', '').toUpperCase() || 'FILE',
      });
    }
  }
  return results;
}

function detectMissingMandatory(files) {
  const names = files.map(f => path.basename(f.path));
  return MANDATORY_FILES.filter(reqFile => !names.includes(reqFile));
}

function mapFileSlotToPath(slot, filename) {
  const safe = sanitizeFilename(filename);
  const slots = {
    manifest: 'app/src/main/AndroidManifest.xml',
    main_activity: 'app/src/main/java/MainActivity.java',
    activity_main: 'app/src/main/res/layout/activity_main.xml',
    styles: 'app/src/main/res/values/styles.xml',
    colors: 'app/src/main/res/values/colors.xml',
    strings: 'app/src/main/res/values/strings.xml',
    build_gradle: 'app/build.gradle',
    settings_gradle: 'settings.gradle',
    gradle_properties: 'gradle.properties',
    drawable: `app/src/main/res/drawable/${safe}`,
    layout: `app/src/main/res/layout/${safe}`,
    java: `app/src/main/java/${safe}`,
    font: `app/src/main/res/font/${safe}`,
    asset: `app/src/main/assets/${safe}`,
  };
  return slots[slot] || safe;
}

function seedAndroidTemplate(projectDir, apkMeta) {
  const pkgPath = apkMeta.packageName.replace(/\./g, '/');
  const write = (rel, content) => {
    const target = safeResolve(projectDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  };

  write('settings.gradle', `rootProject.name = "${apkMeta.appName}"\ninclude ':app'\n`);
  write('build.gradle', `buildscript { repositories { google(); mavenCentral() } dependencies { classpath 'com.android.tools.build:gradle:8.2.2' } }\nallprojects { repositories { google(); mavenCentral() } }\n`);
  write('gradle.properties', `org.gradle.jvmargs=-Xmx1024m\nandroid.useAndroidX=true\n`);
  write(
    'app/build.gradle',
    `plugins { id 'com.android.application' }\nandroid {\n  namespace '${apkMeta.packageName}'\n  compileSdk ${apkMeta.targetSdk}\n  defaultConfig {\n    applicationId '${apkMeta.packageName}'\n    minSdk ${apkMeta.minSdk}\n    targetSdk ${apkMeta.targetSdk}\n    versionCode ${apkMeta.versionCode}\n    versionName '${apkMeta.versionName}'\n  }\n}\n`
  );
  const permLines = (apkMeta.permissionsJson || ['android.permission.INTERNET'])
    .map(p => `  <uses-permission android:name="${p}" />`)
    .join('\n');
  write(
    'app/src/main/AndroidManifest.xml',
    `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n${permLines}\n  <application android:label="${apkMeta.appName}">\n    <activity android:name=".MainActivity" android:exported="true">\n      <intent-filter>\n        <action android:name="android.intent.action.MAIN" />\n        <category android:name="android.intent.category.LAUNCHER" />\n      </intent-filter>\n    </activity>\n  </application>\n</manifest>\n`
  );
  write(
    `app/src/main/java/${pkgPath}/MainActivity.java`,
    `package ${apkMeta.packageName};\nimport android.app.Activity;\nimport android.os.Bundle;\nimport android.widget.TextView;\npublic class MainActivity extends Activity {\n  @Override protected void onCreate(Bundle savedInstanceState) {\n    super.onCreate(savedInstanceState);\n    TextView tv = new TextView(this);\n    tv.setText("${apkMeta.appName}");\n    setContentView(tv);\n  }\n}\n`
  );
  write('app/src/main/res/layout/activity_main.xml', `<?xml version="1.0" encoding="utf-8"?>\n<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android" android:layout_width="match_parent" android:layout_height="match_parent" android:gravity="center">\n  <TextView android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="${apkMeta.appName}" />\n</LinearLayout>\n`);
  write('app/src/main/res/values/strings.xml', `<resources><string name="app_name">${apkMeta.appName}</string></resources>\n`);
  write('app/src/main/res/values/colors.xml', `<resources><color name="primary">#38BDF8</color></resources>\n`);
  write('app/src/main/res/values/styles.xml', `<resources><style name="AppTheme" parent="android:Theme.Material.NoActionBar" /></resources>\n`);
}

router.get('/templates', (_req, res) => res.json({ templates: APK_TEMPLATES }));

router.get('/toolchain', (_req, res) => {
  res.json(checkAndroidToolchain());
});

router.get('/', async (req, res) => {
  const db = getPrisma();
  const projects = await db.project.findMany({
    where: { userId: req.user.id, type: 'ANDROID_APK' },
    include: {
      apkProject: true,
      builds: { orderBy: { startedAt: 'desc' }, take: 5 },
    },
    orderBy: { updatedAt: 'desc' },
  });
  res.json({
    projects: projects.map(p => {
      const dir = path.join(DIRS.apks, p.slug);
      const files = listProjectFilesRecursive(dir);
      return {
        ...p,
        files,
        missingMandatory: detectMissingMandatory(files),
      };
    }),
    toolchain: checkAndroidToolchain(),
  });
});

router.post('/', async (req, res) => {
  const parsed = createApkSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(buildErrorPayload('Invalid APK project configuration', parsed.error.issues.map(i => i.message).join('; ')));
  }

  const db = getPrisma();
  const sub = await getUserSubscription(req.user.id);
  const currentBuilds = await db.buildJob.count({ where: { userId: req.user.id } });
  if (currentBuilds >= sub.apkBuildLimit) {
    return res.status(403).json(buildErrorPayload(`Monthly APK build limit reached (${sub.apkBuildLimit}).`));
  }

  const slug = `${sanitizeSlug(parsed.data.appName)}-${crypto.randomBytes(2).toString('hex')}`;
  const projectDir = path.join(DIRS.apks, slug);
  fs.mkdirSync(projectDir, { recursive: true });

  const project = await db.project.create({
    data: {
      userId: req.user.id,
      name: parsed.data.appName,
      slug,
      description: parsed.data.description || null,
      type: 'ANDROID_APK',
      status: 'STOPPED',
      apkProject: {
        create: {
          appName: parsed.data.appName,
          packageName: parsed.data.packageName,
          versionName: parsed.data.versionName,
          versionCode: parsed.data.versionCode,
          description: parsed.data.description || null,
          minSdk: parsed.data.minSdk,
          targetSdk: parsed.data.targetSdk,
          buildMode: parsed.data.buildMode,
          permissionsJson: parsed.data.permissions || ['android.permission.INTERNET'],
          projectTemplate: parsed.data.templateId || null,
        },
      },
    },
    include: { apkProject: true },
  });

  if (parsed.data.templateId) {
    seedAndroidTemplate(projectDir, project.apkProject);
  }

  const sizeBytes = getDirSizeBytes(projectDir);
  await db.project.update({ where: { id: project.id }, data: { storageBytes: BigInt(sizeBytes) } });

  res.status(201).json({
    project,
    files: listProjectFilesRecursive(projectDir),
  });
});

// Step 2: Upload App Logo (PNG validated)
router.post('/:projectId/logo', upload.single('logo'), async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'ANDROID_APK' },
    include: { apkProject: true },
  });
  if (!project || !project.apkProject) return res.status(404).json(buildErrorPayload('APK project not found'));
  if (!req.file) return res.status(400).json(buildErrorPayload('Please upload a PNG image logo'));

  const dims = readPngDimensions(req.file.path);
  if (!dims) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json(buildErrorPayload('Logo must be a valid PNG image file'));
  }

  const logoDest = path.join(DIRS.apks, project.slug, 'app_logo.png');
  fs.mkdirSync(path.dirname(logoDest), { recursive: true });
  fs.renameSync(req.file.path, logoDest);

  await db.apkProject.update({
    where: { id: project.apkProject.id },
    data: { logoPath: logoDest, logoWidth: dims.width, logoHeight: dims.height },
  });

  res.json({ logoUrl: `/api/apk/${project.id}/logo`, dimensions: dims });
});

router.get('/:projectId/logo', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'ANDROID_APK' },
    include: { apkProject: true },
  });
  if (!project?.apkProject?.logoPath || !fs.existsSync(project.apkProject.logoPath)) {
    return res.status(404).end();
  }
  res.sendFile(project.apkProject.logoPath);
});

// Step 3: Step-by-step file or full ZIP upload
router.post('/:projectId/upload', upload.array('files', 40), async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'ANDROID_APK' },
    include: { apkProject: true },
  });
  if (!project) return res.status(404).json(buildErrorPayload('APK project not found'));
  if (!req.files || req.files.length === 0) return res.status(400).json(buildErrorPayload('No files uploaded'));

  const projectDir = path.join(DIRS.apks, project.slug);
  fs.mkdirSync(projectDir, { recursive: true });
  const slot = String(req.body.slot || '');

  try {
    for (const file of req.files) {
      if (path.extname(file.originalname).toLowerCase() === '.zip') {
        extractZipSafely(file.path, projectDir, { maxFiles: 600, maxTotalBytes: 120 * 1024 * 1024 });
        fs.unlinkSync(file.path);
      } else {
        const rel = slot ? mapFileSlotToPath(slot, file.originalname) : sanitizeFilename(file.originalname);
        const dest = safeResolve(projectDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(file.path, dest);
      }
    }
    const files = listProjectFilesRecursive(projectDir);
    const sizeBytes = getDirSizeBytes(projectDir);
    await db.project.update({ where: { id: project.id }, data: { storageBytes: BigInt(sizeBytes) } });
    res.json({ files, missingMandatory: detectMissingMandatory(files), storageBytes: sizeBytes });
  } catch (err) {
    for (const f of req.files) if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
    res.status(400).json(buildErrorPayload('APK file upload failed', err.message));
  }
});

// Step 5: Real Gradle/Android SDK Build
router.post('/:projectId/build', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'ANDROID_APK' },
    include: { apkProject: true },
  });
  if (!project || !project.apkProject) return res.status(404).json(buildErrorPayload('APK project not found'));

  const projectDir = path.join(DIRS.apks, project.slug);
  const files = listProjectFilesRecursive(projectDir);
  const missing = detectMissingMandatory(files);
  if (missing.length > 0) {
    return res.status(400).json(buildErrorPayload(`Missing mandatory Android files: ${missing.join(', ')}`));
  }

  const job = await db.buildJob.create({
    data: {
      projectId: project.id,
      userId: req.user.id,
      status: 'BUILDING',
      progress: 10,
      stage: 'Checking Android build environment',
      logs: `[${new Date().toISOString()}] Build queued for ${project.apkProject.appName} (${project.apkProject.packageName})\n`,
    },
  });

  const toolchain = checkAndroidToolchain();
  if (!toolchain.hasJava || !toolchain.hasGradle || !toolchain.hasSdk) {
    const missingTools = [];
    if (!toolchain.hasJava) missingTools.push('Java JDK (javac)');
    if (!toolchain.hasGradle) missingTools.push('Gradle');
    if (!toolchain.hasSdk) missingTools.push('Android SDK (ANDROID_HOME)');
    const msg = `Cannot compile real APK on this host. Missing required build tools: ${missingTools.join(', ')}.`;
    const errPayload = buildErrorPayload(msg, 'ANDROID_TOOLCHAIN_MISSING');
    await db.buildJob.update({
      where: { id: job.id },
      data: {
        status: 'FAILED',
        progress: 100,
        stage: 'Environment missing',
        errorId: errPayload.errorId,
        errorMessage: msg,
        logs: `${job.logs}[${new Date().toISOString()}] ERROR (${errPayload.errorId}): ${msg}\n`,
        finishedAt: new Date(),
      },
    });
    return res.status(503).json({ jobId: job.id, status: 'FAILED', error: errPayload, toolchain });
  }

  // Real isolated Gradle build execution
  const startTime = Date.now();
  const task = project.apkProject.buildMode === 'RELEASE' ? 'assembleRelease' : 'assembleDebug';
  const child = spawn(toolchain.gradleCmd, [task, '--no-daemon'], {
    cwd: projectDir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      JAVA_HOME: process.env.JAVA_HOME,
      ANDROID_HOME: toolchain.androidHome,
      ANDROID_SDK_ROOT: toolchain.androidHome,
    },
  });

  activeBuilds.set(job.id, child);
  let logBuffer = job.logs;

  const pushProgress = async (chunk, stage, progress) => {
    const line = redactSecrets(chunk.toString());
    logBuffer += line;
    broadcastEvent(`build:${job.id}`, 'progress', { jobId: job.id, line, stage, progress });
  };

  child.stdout.on('data', d => {
    const s = d.toString();
    let stage = 'Compiling Java';
    let progress = 45;
    if (s.includes('mergeDebugResources') || s.includes('processDebugResources')) { stage = 'Processing XML resources'; progress = 60; }
    else if (s.includes('dexBuilder') || s.includes('packageDebug')) { stage = 'Packaging application'; progress = 80; }
    else if (s.includes('sign')) { stage = 'Signing APK'; progress = 92; }
    pushProgress(s, stage, progress);
  });

  child.stderr.on('data', d => pushProgress(d, 'Building', 50));

  const timeoutMs = Number(process.env.APK_BUILD_TIMEOUT_MS || 300000);
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
  }, timeoutMs);

  child.on('close', async code => {
    clearTimeout(timer);
    activeBuilds.delete(job.id);
    const durationSeconds = Math.round((Date.now() - startTime) / 1000);

    if (code === 0) {
      const apkDir = path.join(projectDir, 'app/build/outputs/apk', project.apkProject.buildMode.toLowerCase());
      let apkPath = null;
      if (fs.existsSync(apkDir)) {
        const apkFile = fs.readdirSync(apkDir).find(f => f.endsWith('.apk'));
        if (apkFile) apkPath = path.join(apkDir, apkFile);
      }
      const sizeBytes = apkPath ? fs.statSync(apkPath).size : 0;

      await db.buildJob.update({
        where: { id: job.id },
        data: {
          status: 'RUNNING',
          progress: 100,
          stage: 'Completed',
          logs: logBuffer,
          artifactPath: apkPath,
          artifactSizeBytes: BigInt(sizeBytes),
          durationSeconds,
          finishedAt: new Date(),
        },
      });
      await db.apkProject.update({
        where: { id: project.apkProject.id },
        data: { lastApkPath: apkPath, lastApkSizeBytes: BigInt(sizeBytes), lastBuildAt: new Date() },
      });
      await createNotification({
        userId: req.user.id,
        type: 'APK_SUCCESS',
        title: `APK Built: ${project.apkProject.appName}`,
        message: `Ready to download (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB).`,
        projectId: project.id,
      });
      dispatchWebhooks(req.user.id, 'apk.build.success', { projectId: project.id, jobId: job.id });
      broadcastEvent(`build:${job.id}`, 'done', { jobId: job.id, status: 'COMPLETED', sizeBytes });
    } else {
      const errPayload = buildErrorPayload('Gradle build failed. Check build logs for file and line errors.', `Exit code ${code}`);
      await db.buildJob.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          progress: 100,
          stage: 'Failed',
          logs: logBuffer,
          durationSeconds,
          errorId: errPayload.errorId,
          errorMessage: errPayload.message,
          finishedAt: new Date(),
        },
      });
      await createNotification({
        userId: req.user.id,
        type: 'APK_FAILURE',
        title: `APK Build Failed: ${project.apkProject.appName}`,
        message: `${errPayload.errorId} — Review build logs for details.`,
        projectId: project.id,
      });
      dispatchWebhooks(req.user.id, 'apk.build.failure', { projectId: project.id, jobId: job.id, errorId: errPayload.errorId });
      broadcastEvent(`build:${job.id}`, 'done', { jobId: job.id, status: 'FAILED', errorId: errPayload.errorId });
    }
  });

  res.status(202).json({ jobId: job.id, status: 'BUILDING', streamUrl: `/api/apk/jobs/${job.id}/stream` });
});

router.get('/jobs/:jobId/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  addSseClient(`build:${req.params.jobId}`, res);
});

router.post('/jobs/:jobId/cancel', async (req, res) => {
  const child = activeBuilds.get(req.params.jobId);
  if (child) {
    child.kill('SIGTERM');
    activeBuilds.delete(req.params.jobId);
    return res.json({ success: true, cancelled: true });
  }
  res.status(404).json(buildErrorPayload('No active build found for that job ID'));
});

router.get('/:projectId/download', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'ANDROID_APK' },
    include: { apkProject: true },
  });
  if (!project?.apkProject?.lastApkPath || !fs.existsSync(project.apkProject.lastApkPath)) {
    return res.status(404).json(buildErrorPayload('No built APK artifact is available yet'));
  }
  const downloadName = `${sanitizeFilename(project.apkProject.appName)}-${project.apkProject.versionName}.apk`;
  res.download(project.apkProject.lastApkPath, downloadName);
});

router.delete('/:projectId', async (req, res) => {
  const db = getPrisma();
  const project = await db.project.findFirst({
    where: { id: req.params.projectId, userId: req.user.id, type: 'ANDROID_APK' },
  });
  if (!project) return res.status(404).json(buildErrorPayload('APK project not found'));

  const dir = path.join(DIRS.apks, project.slug);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  await db.project.delete({ where: { id: project.id } });
  await writeAuditLog({ userId: req.user.id, action: 'APK_PROJECT_DELETED', entityId: project.id, ipAddress: req.ip });
  res.json({ success: true });
});

module.exports = { router };
