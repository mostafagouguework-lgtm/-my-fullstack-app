import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import dotenv from 'dotenv';
import multer from 'multer';
import JSZip from 'jszip';
import { z } from 'zod';
import {
  DATA_DIR,
  SITES_DIR,
  cleanExpiredRecords,
  deleteDirectorySafe,
  getDeploymentDiskDir,
  getProjectStorageUsed,
  getUserPlan,
  getUserStorageUsed,
  isAdminConfigured,
  loadDb,
  logActivity,
  saveDb,
  toPublicUser,
} from './server/db.ts';
import {
  constantTimeEqual,
  generateId,
  generateToken,
  hashPassword,
  hashToken,
  isValidDomain,
  isValidProjectSlug,
  normalizeDomain,
  sanitizeSlug,
  verifyPassword,
} from './server/security/crypto.ts';
import {
  clearSessionCookie,
  createRateLimiter,
  csrfProtection,
  requireAdmin,
  requireAuth,
  setSessionCookie,
} from './server/security/middleware.ts';
import type { AuthenticatedRequest } from './server/security/middleware.ts';
import { resolveMimeType, safeResolveWithinBase } from './server/security/zip.ts';
import {
  buildPublicUrls,
  cancelDeployment,
  enqueueDeployment,
  getQueueStats,
  rollbackToDeployment,
} from './server/deployment/engine.ts';
import { buildRequiredDnsRecords, verifyDomainDns } from './server/domains/verify.ts';
import type { DeploymentRecord, ProjectRecord, UserRecord } from './server/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Ensure persistent directories and database exist on boot
loadDb();

function getRequestOrigin(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL') {
    return configured.replace(/\/$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`)
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

// Baseline security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Helper to serve static files from a published deployment directory safely
function serveDeploymentAsset(
  res: Response,
  project: ProjectRecord,
  deployment: DeploymentRecord,
  assetRelPath: string
): void {
  const deployDir = getDeploymentDiskDir(deployment);
  const cleaned = decodeURIComponent(assetRelPath).replace(/^\/+/, '');
  let candidate = cleaned || 'index.html';

  try {
    let targetPath = safeResolveWithinBase(deployDir, candidate);
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      candidate = path.posix.join(candidate, 'index.html');
      targetPath = safeResolveWithinBase(deployDir, candidate);
    }

    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      // Only apply SPA fallback for navigation-style paths without file extensions
      const ext = path.posix.extname(candidate);
      if (project.spaFallback && !ext) {
        candidate = 'index.html';
        targetPath = safeResolveWithinBase(deployDir, 'index.html');
      } else {
        res.status(404).type('html').send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404 — Not Found</title></head><body style="font-family:Inter,sans-serif;background:#100C20;color:#FCFCFC;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center;padding:2rem"><h1 style="font-weight:500;font-size:2rem;margin:0 0 0.5rem">404</h1><p style="color:#B7B5C6;margin:0">The requested asset was not found in this deployment.</p></div></body></html>`
        );
        return;
      }
    }

    const stat = fs.statSync(targetPath);
    const mimeType = resolveMimeType(targetPath);
    const isHtml = mimeType.startsWith('text/html');

    // Strict sandbox CSP isolates user-uploaded JS inside an opaque origin so it cannot
    // access dashboard sessions, storage, or API endpoints even on preview hostnames.
    res.setHeader(
      'Content-Security-Policy',
      'sandbox allow-scripts allow-forms allow-popups allow-downloads allow-modals'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader(
      'Cache-Control',
      isHtml ? 'no-cache, max-age=0, must-revalidate' : 'public, max-age=3600'
    );

    const stream = fs.createReadStream(targetPath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).send('Failed to read asset.');
    });
    stream.pipe(res);
  } catch {
    res.status(400).send('Invalid asset path.');
  }
}

// Optional wildcard subdomain & custom domain host routing when BASE_DOMAIN is configured
app.use((req, res, next) => {
  const db = loadDb();
  const baseDomain = db.platformConfig.baseDomain.toLowerCase();
  if (!baseDomain) {
    next();
    return;
  }

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');

  if (!host || host === baseDomain || host === `www.${baseDomain}` || host === `app.${baseDomain}`) {
    next();
    return;
  }

  // Check wildcard subdomain (<slug>.<baseDomain>)
  if (host.endsWith(`.${baseDomain}`)) {
    const slug = host.slice(0, -(baseDomain.length + 1));
    const project = db.projects.find((p) => p.slug === slug);
    if (project && project.productionDeploymentId) {
      const deployment = db.deployments.find(
        (d) => d.id === project.productionDeploymentId && d.status === 'published'
      );
      if (deployment) {
        serveDeploymentAsset(res, project, deployment, req.path);
        return;
      }
    }
    res.status(404).type('html').send(
      '<!doctype html><html><body style="font-family:Inter,sans-serif;background:#100C20;color:#FCFCFC;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div><h1>Site not found</h1><p style="color:#B7B5C6">No published deployment is bound to this subdomain.</p></div></body></html>'
    );
    return;
  }

  // Check verified custom domain
  const domainRec = db.domains.find(
    (d) => d.domain === host && d.verificationStatus === 'verified' && d.sslStatus === 'active'
  );
  if (domainRec) {
    const project = db.projects.find((p) => p.id === domainRec.projectId);
    if (project && project.productionDeploymentId) {
      const deployment = db.deployments.find(
        (d) => d.id === project.productionDeploymentId && d.status === 'published'
      );
      if (deployment) {
        serveDeploymentAsset(res, project, deployment, req.path);
        return;
      }
    }
  }

  next();
});

// Public path-based hosting routes (always operational in preview & single-host deployments)
// Versioned immutable deployment URL: /sites/:slug/v/:version/*
app.get('/sites/:slug/v/:version', (req, res) => {
  if (!req.originalUrl.split('?')[0].endsWith('/')) {
    res.redirect(301, `${req.originalUrl.split('?')[0]}/`);
    return;
  }
  const db = loadDb();
  const project = db.projects.find((p) => p.slug === req.params.slug.toLowerCase());
  const versionNum = Number(req.params.version);
  if (!project || !Number.isInteger(versionNum)) {
    res.status(404).send('Deployment not found.');
    return;
  }
  const deployment = db.deployments.find(
    (d) => d.projectId === project.id && d.version === versionNum && d.status === 'published'
  );
  if (!deployment) {
    res.status(404).send('Published deployment version not found.');
    return;
  }
  serveDeploymentAsset(res, project, deployment, 'index.html');
});

app.get('/sites/:slug/v/:version/*', (req, res) => {
  const db = loadDb();
  const project = db.projects.find((p) => p.slug === req.params.slug.toLowerCase());
  const versionNum = Number(req.params.version);
  if (!project || !Number.isInteger(versionNum)) {
    res.status(404).send('Deployment not found.');
    return;
  }
  const deployment = db.deployments.find(
    (d) => d.projectId === project.id && d.version === versionNum && d.status === 'published'
  );
  if (!deployment) {
    res.status(404).send('Published deployment version not found.');
    return;
  }
  const wildcardPath = (req.params as Record<string, string>)[0] || 'index.html';
  serveDeploymentAsset(res, project, deployment, wildcardPath);
});

// Production project URL: /sites/:slug/*
app.get('/sites/:slug', (req, res) => {
  const pathOnly = req.originalUrl.split('?')[0];
  if (!pathOnly.endsWith('/')) {
    res.redirect(301, `${pathOnly}/`);
    return;
  }
  const db = loadDb();
  const project = db.projects.find((p) => p.slug === req.params.slug.toLowerCase());
  if (!project || !project.productionDeploymentId) {
    res.status(404).type('html').send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Site Not Published — GOG Deploy</title></head><body style="font-family:Inter,sans-serif;background:#100C20;color:#FCFCFC;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center;max-width:440px;padding:2rem"><h1 style="font-weight:500;font-size:1.75rem;margin:0 0 0.75rem">No live deployment yet</h1><p style="color:#B7B5C6;line-height:1.6;margin:0">Upload a ZIP archive containing an index.html file from the GOG Deploy dashboard to publish this website.</p></div></body></html>`
    );
    return;
  }
  const deployment = db.deployments.find(
    (d) => d.id === project.productionDeploymentId && d.status === 'published'
  );
  if (!deployment) {
    res.status(404).send('Published deployment not found.');
    return;
  }
  serveDeploymentAsset(res, project, deployment, 'index.html');
});

app.get('/sites/:slug/*', (req, res) => {
  const db = loadDb();
  const project = db.projects.find((p) => p.slug === req.params.slug.toLowerCase());
  if (!project || !project.productionDeploymentId) {
    res.status(404).send('Site not published.');
    return;
  }
  const deployment = db.deployments.find(
    (d) => d.id === project.productionDeploymentId && d.status === 'published'
  );
  if (!deployment) {
    res.status(404).send('Published deployment not found.');
    return;
  }
  const wildcardPath = (req.params as Record<string, string>)[0] || 'index.html';
  serveDeploymentAsset(res, project, deployment, wildcardPath);
});

// Body parsing & CSRF protection for /api routes
app.use('/api', express.json({ limit: '1mb' }));
app.use('/api', csrfProtection);

// Rate limiters
const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 40, label: 'authentication' });
const uploadLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 25, label: 'deployment upload' });

const maxUploadMb = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 25));
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Math.max(maxUploadMb, 100) * 1024 * 1024, // per-plan limit enforced inside handler/worker
    files: 1,
  },
});

// --- PUBLIC ENDPOINTS ---

app.get('/api/health', (_req, res) => {
  const db = loadDb();
  res.json({
    status: 'ok',
    dataDirConfigured: fs.existsSync(DATA_DIR),
    sitesDirConfigured: fs.existsSync(SITES_DIR),
    queue: getQueueStats(),
    timestamp: new Date().toISOString(),
    plansCount: db.plans.length,
  });
});

app.get('/api/plans', (_req, res) => {
  const db = loadDb();
  res.json({
    plans: db.plans,
    paymentsEnabled: db.platformConfig.paymentsEnabled,
  });
});

app.get('/api/config/public', (_req, res) => {
  const db = loadDb();
  res.json({
    paymentsEnabled: db.platformConfig.paymentsEnabled,
    smtpConfigured: db.platformConfig.smtpConfigured,
    baseDomain: db.platformConfig.baseDomain,
    publicSitesBaseUrl: db.platformConfig.publicSitesBaseUrl,
    registrationOpen: db.platformConfig.registrationOpen,
    maintenanceMode: db.platformConfig.maintenanceMode,
    maxUploadBytesDefault: db.platformConfig.maxUploadBytesDefault,
    adminConfigured: isAdminConfigured(),
    hasEnvAdminPasscode: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    hasAdminUser: db.users.some((u) => u.role === 'admin'),
  });
});

// --- AUTHENTICATION ---

function createSessionForUser(req: Request, res: Response, user: UserRecord): string {
  const db = loadDb();
  const rawToken = generateToken(32);
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);

  db.sessions.push({
    tokenHash,
    userId: user.id,
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
  });

  user.lastLoginAt = now.toISOString();
  setSessionCookie(res, rawToken, Math.floor(SESSION_TTL_MS / 1000));
  return rawToken;
}

const registerSchema = z.object({
  email: z.string().email('Please enter a valid email address.').max(160),
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters.').max(80),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
});

app.post('/api/auth/register', authLimiter, async (req, res) => {
  const db = loadDb();
  if (!db.platformConfig.registrationOpen) {
    res.status(403).json({ error: 'New account registrations are currently closed.' });
    return;
  }

  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
    return;
  }

  const email = parsed.data.email.toLowerCase().trim();
  if (db.users.some((u) => u.email === email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const now = new Date().toISOString();
  const user: UserRecord = {
    id: generateId('usr'),
    email,
    displayName: parsed.data.displayName,
    passwordHash: await hashPassword(parsed.data.password),
    role: 'user', // Never allow client self-promotion
    status: 'active',
    planId: db.plans[0]?.id || 'plan_free',
    emailVerified: false,
    avatarUrl: null,
    bio: '',
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
  };

  db.users.push(user);

  // Create email verification token
  const rawVerifyToken = generateToken(24);
  db.tokens.push({
    id: generateId('tok'),
    userId: user.id,
    tokenHash: hashToken(rawVerifyToken),
    type: 'email_verification',
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(),
    usedAt: null,
    createdAt: now,
  });

  const sessionToken = createSessionForUser(req, res, user);
  logActivity(db, {
    userId: user.id,
    action: 'auth.registered',
    targetType: 'auth',
    targetId: user.id,
    summary: `Account created for ${user.email}`,
    metadata: { email: user.email },
  });

  await saveDb(db);

  res.status(201).json({
    user: toPublicUser(user),
    sessionToken,
    plan: getUserPlan(db, user),
    smtpConfigured: db.platformConfig.smtpConfigured,
    // Expose preview verification token only when no SMTP provider is configured
    verificationTokenPreview: db.platformConfig.smtpConfigured ? undefined : rawVerifyToken,
  });
});

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address.').max(160),
  password: z.string().min(1, 'Password is required.').max(128),
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials.' });
    return;
  }

  const db = loadDb();
  const email = parsed.data.email.toLowerCase().trim();
  const user = db.users.find((u) => u.email === email);
  if (!user) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  if (user.status === 'suspended') {
    res.status(403).json({ error: 'This account is suspended. Contact an administrator for assistance.' });
    return;
  }

  const valid = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  cleanExpiredRecords(db);
  const sessionToken = createSessionForUser(req, res, user);
  logActivity(db, {
    userId: user.id,
    action: 'auth.login',
    targetType: 'auth',
    targetId: user.id,
    summary: `Signed in from dashboard`,
    metadata: {},
  });
  await saveDb(db);

  res.json({
    user: toPublicUser(user),
    sessionToken,
    plan: getUserPlan(db, user),
  });
});

app.post('/api/auth/logout', async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const authHeader = req.headers.authorization;
  const tokensToRemove: string[] = [];
  if (authHeader?.startsWith('Bearer ')) {
    tokensToRemove.push(hashToken(authHeader.slice(7).trim()));
  }
  const rawCookie = req.headers.cookie || '';
  const match = rawCookie.match(/(?:^|;\s*)gog_session=([^;]+)/);
  if (match?.[1]) {
    tokensToRemove.push(hashToken(decodeURIComponent(match[1])));
  }
  if (tokensToRemove.length > 0) {
    db.sessions = db.sessions.filter((s) => !tokensToRemove.includes(s.tokenHash));
    await saveDb(db);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  res.json({
    user: toPublicUser(user),
    plan: getUserPlan(db, user),
    storageUsedBytes: getUserStorageUsed(db, user.id),
  });
});

// First-run one-time admin bootstrap claim (locked once claimed or when ADMIN_PASSCODE is set)
const claimAdminSchema = z.object({
  email: z.string().email().max(160),
  displayName: z.string().trim().min(2).max(80),
  password: z.string().min(10, 'Admin password must be at least 10 characters.').max(128),
});

app.post('/api/auth/claim-admin', authLimiter, async (req, res) => {
  const db = loadDb();
  if (process.env.ADMIN_PASSCODE?.trim()) {
    res.status(403).json({
      error: 'First-run admin claim is disabled because ADMIN_PASSCODE is configured on the server.',
    });
    return;
  }
  if (db.platformConfig.adminPasscodeClaimHash || db.users.some((u) => u.role === 'admin')) {
    res.status(403).json({ error: 'An administrator account has already been claimed.' });
    return;
  }

  const parsed = claimAdminSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid admin claim input.' });
    return;
  }

  const email = parsed.data.email.toLowerCase().trim();
  const now = new Date().toISOString();
  const passwordHash = await hashPassword(parsed.data.password);

  let user = db.users.find((u) => u.email === email);
  if (user) {
    user.role = 'admin';
    user.passwordHash = passwordHash;
    user.displayName = parsed.data.displayName;
    user.emailVerified = true;
    user.updatedAt = now;
  } else {
    user = {
      id: generateId('usr'),
      email,
      displayName: parsed.data.displayName,
      passwordHash,
      role: 'admin',
      status: 'active',
      planId: 'plan_business',
      emailVerified: true,
      avatarUrl: null,
      bio: 'Platform Administrator',
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    db.users.push(user);
  }

  db.platformConfig.adminPasscodeClaimHash = passwordHash;
  db.platformConfig.updatedAt = now;
  const sessionToken = createSessionForUser(req, res, user);

  logActivity(db, {
    userId: user.id,
    action: 'admin.claimed',
    targetType: 'admin',
    targetId: user.id,
    summary: `Initial administrator account claimed by ${user.email}`,
    metadata: { email: user.email },
  });

  await saveDb(db);
  res.status(201).json({
    user: toPublicUser(user),
    sessionToken,
    plan: getUserPlan(db, user),
  });
});

// Env passcode admin sign-in (active only when ADMIN_PASSCODE env var is configured)
app.post('/api/auth/admin-passcode', authLimiter, async (req, res) => {
  const configuredPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (!configuredPasscode) {
    res.status(404).json({ error: 'ADMIN_PASSCODE is not configured on this server.' });
    return;
  }
  const passcode = String(req.body?.passcode || '');
  if (!constantTimeEqual(passcode, configuredPasscode)) {
    res.status(401).json({ error: 'Invalid administrator passcode.' });
    return;
  }

  const db = loadDb();
  const adminEmail = (process.env.ADMIN_EMAIL || req.body?.email || 'admin@gogdeploy.local')
    .toLowerCase()
    .trim();
  let adminUser = db.users.find((u) => u.role === 'admin' || u.email === adminEmail);
  const now = new Date().toISOString();
  if (!adminUser) {
    adminUser = {
      id: generateId('usr'),
      email: adminEmail,
      displayName: 'Platform Admin',
      passwordHash: await hashPassword(generateToken(32)),
      role: 'admin',
      status: 'active',
      planId: 'plan_business',
      emailVerified: true,
      avatarUrl: null,
      bio: 'Platform Administrator',
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    db.users.push(adminUser);
  } else {
    adminUser.role = 'admin';
    adminUser.status = 'active';
  }

  const sessionToken = createSessionForUser(req, res, adminUser);
  await saveDb(db);

  res.json({
    user: toPublicUser(adminUser),
    sessionToken,
    plan: getUserPlan(db, adminUser),
  });
});

app.post('/api/auth/forgot-password', authLimiter, async (req, res) => {
  const email = String(req.body?.email || '').toLowerCase().trim();
  if (!email) {
    res.status(400).json({ error: 'Please provide your email address.' });
    return;
  }
  const db = loadDb();
  const user = db.users.find((u) => u.email === email);
  let resetTokenPreview: string | undefined;

  if (user) {
    const rawToken = generateToken(24);
    db.tokens.push({
      id: generateId('tok'),
      userId: user.id,
      tokenHash: hashToken(rawToken),
      type: 'password_reset',
      expiresAt: new Date(Date.now() + 1000 * 60 * 30).toISOString(),
      usedAt: null,
      createdAt: new Date().toISOString(),
    });
    await saveDb(db);
    if (!db.platformConfig.smtpConfigured) {
      resetTokenPreview = rawToken;
    }
  }

  res.json({
    ok: true,
    smtpConfigured: db.platformConfig.smtpConfigured,
    message: db.platformConfig.smtpConfigured
      ? 'If that email exists, a password reset link has been sent.'
      : 'SMTP email delivery is not configured on this instance. Use the generated reset token below to complete your reset.',
    resetTokenPreview,
  });
});

app.post('/api/auth/reset-password', authLimiter, async (req, res) => {
  const rawToken = String(req.body?.token || '').trim();
  const newPassword = String(req.body?.newPassword || '');
  if (!rawToken || newPassword.length < 8) {
    res.status(400).json({ error: 'Provide a valid reset token and a password of at least 8 characters.' });
    return;
  }

  const db = loadDb();
  const tokenHash = hashToken(rawToken);
  const record = db.tokens.find(
    (t) =>
      t.type === 'password_reset' &&
      t.tokenHash === tokenHash &&
      !t.usedAt &&
      new Date(t.expiresAt).getTime() > Date.now()
  );
  if (!record) {
    res.status(400).json({ error: 'Reset token is invalid or has expired.' });
    return;
  }

  const user = db.users.find((u) => u.id === record.userId);
  if (!user) {
    res.status(404).json({ error: 'Associated user account not found.' });
    return;
  }

  user.passwordHash = await hashPassword(newPassword);
  user.updatedAt = new Date().toISOString();
  record.usedAt = user.updatedAt;
  // Invalidate existing sessions on password reset
  db.sessions = db.sessions.filter((s) => s.userId !== user.id);

  logActivity(db, {
    userId: user.id,
    action: 'auth.password_reset',
    targetType: 'auth',
    targetId: user.id,
    summary: 'Password was reset successfully',
    metadata: {},
  });
  await saveDb(db);

  res.json({ ok: true, message: 'Password updated. Please sign in with your new password.' });
});

app.post('/api/auth/request-verification', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  if (user.emailVerified) {
    res.json({ ok: true, message: 'Your email is already verified.' });
    return;
  }
  const rawToken = generateToken(24);
  db.tokens.push({
    id: generateId('tok'),
    userId: user.id,
    tokenHash: hashToken(rawToken),
    type: 'email_verification',
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(),
    usedAt: null,
    createdAt: new Date().toISOString(),
  });
  await saveDb(db);

  res.json({
    ok: true,
    smtpConfigured: db.platformConfig.smtpConfigured,
    verificationTokenPreview: db.platformConfig.smtpConfigured ? undefined : rawToken,
    message: db.platformConfig.smtpConfigured
      ? 'Verification link sent to your email address.'
      : 'SMTP is not configured on this server. Use the verification token shown below to confirm your email.',
  });
});

app.post('/api/auth/verify-email', async (req, res) => {
  const rawToken = String(req.body?.token || '').trim();
  if (!rawToken) {
    res.status(400).json({ error: 'Verification token is required.' });
    return;
  }
  const db = loadDb();
  const tokenHash = hashToken(rawToken);
  const record = db.tokens.find(
    (t) =>
      t.type === 'email_verification' &&
      t.tokenHash === tokenHash &&
      !t.usedAt &&
      new Date(t.expiresAt).getTime() > Date.now()
  );
  if (!record) {
    res.status(400).json({ error: 'Verification token is invalid or expired.' });
    return;
  }
  const user = db.users.find((u) => u.id === record.userId);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  user.emailVerified = true;
  user.updatedAt = new Date().toISOString();
  record.usedAt = user.updatedAt;
  logActivity(db, {
    userId: user.id,
    action: 'auth.email_verified',
    targetType: 'auth',
    targetId: user.id,
    summary: `Email address ${user.email} verified`,
    metadata: {},
  });
  await saveDb(db);
  res.json({ ok: true, user: toPublicUser(user) });
});

// --- DASHBOARD OVERVIEW ---

app.get('/api/dashboard/overview', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  const plan = getUserPlan(db, user);

  const projects = db.projects.filter((p) => p.userId === user.id);
  const deployments = db.deployments.filter((d) => d.userId === user.id);
  const published = deployments.filter((d) => d.status === 'published');
  const failed = deployments.filter((d) => d.status === 'failed');
  const storageUsedBytes = getUserStorageUsed(db, user.id);

  // Build real daily deployment history ONLY when deployments actually exist
  const chartData: { date: string; published: number; failed: number }[] = [];
  if (deployments.length > 0) {
    const byDay = new Map<string, { published: number; failed: number }>();
    for (const d of deployments) {
      const day = d.createdAt.slice(0, 10);
      const bucket = byDay.get(day) ?? { published: 0, failed: 0 };
      if (d.status === 'published') bucket.published += 1;
      if (d.status === 'failed') bucket.failed += 1;
      byDay.set(day, bucket);
    }
    const sortedDays = Array.from(byDay.keys()).sort().slice(-14);
    for (const day of sortedDays) {
      const entry = byDay.get(day)!;
      chartData.push({
        date: day.slice(5),
        published: entry.published,
        failed: entry.failed,
      });
    }
  }

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const recentDeployments = deployments
    .slice(0, 6)
    .map((d) => ({
      ...d,
      projectName: projectMap.get(d.projectId)?.name || 'Unknown project',
      projectSlug: projectMap.get(d.projectId)?.slug || '',
      logs: undefined,
    }));

  const recentActivity = db.activityLogs.filter((a) => a.userId === user.id).slice(0, 8);

  res.json({
    stats: {
      totalProjects: projects.length,
      projectLimit: plan.projectLimit,
      successfulDeployments: published.length,
      failedDeployments: failed.length,
      totalDeployments: deployments.length,
      storageUsedBytes,
      storageLimitBytes: plan.storageLimitBytes,
      domainsCount: db.domains.filter((dom) => dom.userId === user.id).length,
    },
    chartData,
    recentDeployments,
    recentActivity,
    plan,
  });
});

// --- PROJECTS ---

function enrichProject(db: ReturnType<typeof loadDb>, project: ProjectRecord, requestOrigin: string) {
  const deps = db.deployments.filter((d) => d.projectId === project.id);
  const latestDep = deps[0] ?? null;
  const prodDep = project.productionDeploymentId
    ? deps.find((d) => d.id === project.productionDeploymentId) ?? null
    : null;
  const urls = prodDep ? buildPublicUrls(project, prodDep.version, requestOrigin) : null;
  return {
    ...project,
    deploymentCount: deps.length,
    storageUsedBytes: getProjectStorageUsed(db, project.id),
    latestDeployment: latestDep
      ? {
          id: latestDep.id,
          version: latestDep.version,
          status: latestDep.status,
          createdAt: latestDep.createdAt,
          publishedAt: latestDep.publishedAt,
          errorMessage: latestDep.errorMessage,
          publicUrl: latestDep.publicUrl,
          fileCount: latestDep.fileCount,
          storageSize: latestDep.storageSize,
        }
      : null,
    productionUrl: urls?.publicUrl ?? null,
    domainsCount: db.domains.filter((d) => d.projectId === project.id).length,
  };
}

app.get('/api/projects', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const origin = getRequestOrigin(req);
  const userProjects = db.projects
    .filter((p) => p.userId === req.user!.id)
    .map((p) => enrichProject(db, p, origin));
  res.json({ projects: userProjects });
});

const createProjectSchema = z.object({
  name: z.string().trim().min(2, 'Project name must be at least 2 characters.').max(64),
  slug: z.string().trim().optional(),
  description: z.string().trim().max(240).optional(),
  spaFallback: z.boolean().optional(),
});

app.post('/api/projects', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid project data.' });
    return;
  }

  const db = loadDb();
  const user = req.user!;
  const plan = getUserPlan(db, user);
  const ownedCount = db.projects.filter((p) => p.userId === user.id).length;
  if (ownedCount >= plan.projectLimit) {
    res.status(403).json({
      error: `Project limit reached (${ownedCount}/${plan.projectLimit} on ${plan.name} plan).`,
    });
    return;
  }

  const rawSlug = parsed.data.slug ? sanitizeSlug(parsed.data.slug) : sanitizeSlug(parsed.data.name);
  const slugCheck = isValidProjectSlug(rawSlug);
  if (!slugCheck.ok) {
    res.status(400).json({ error: slugCheck.error });
    return;
  }

  if (db.projects.some((p) => p.slug === rawSlug)) {
    res.status(409).json({
      error: `The URL slug "${rawSlug}" is already taken. Please choose a different subdomain slug.`,
    });
    return;
  }

  const now = new Date().toISOString();
  const project: ProjectRecord = {
    id: generateId('prj'),
    userId: user.id,
    name: parsed.data.name,
    slug: rawSlug,
    description: parsed.data.description || '',
    spaFallback: Boolean(parsed.data.spaFallback ?? true),
    productionDeploymentId: null,
    frameworkHint: 'Pending upload',
    createdAt: now,
    updatedAt: now,
  };

  db.projects.unshift(project);
  logActivity(db, {
    userId: user.id,
    action: 'project.created',
    targetType: 'project',
    targetId: project.id,
    summary: `Created project "${project.name}" (${project.slug})`,
    metadata: { slug: project.slug },
  });
  await saveDb(db);

  res.status(201).json({ project: enrichProject(db, project, getRequestOrigin(req)) });
});

app.get('/api/projects/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const project = db.projects.find((p) => p.id === req.params.id);
  if (!project || (project.userId !== req.user!.id && req.user!.role !== 'admin')) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const deployments = db.deployments
    .filter((d) => d.projectId === project.id)
    .map((d) => ({ ...d, logs: d.logs.slice(-20) }));
  const domains = db.domains.filter((d) => d.projectId === project.id);

  res.json({
    project: enrichProject(db, project, getRequestOrigin(req)),
    deployments,
    domains,
  });
});

app.patch('/api/projects/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const project = db.projects.find((p) => p.id === req.params.id);
  if (!project || (project.userId !== req.user!.id && req.user!.role !== 'admin')) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : undefined;
  const description = req.body?.description !== undefined ? String(req.body.description).trim() : undefined;
  const spaFallback = req.body?.spaFallback !== undefined ? Boolean(req.body.spaFallback) : undefined;

  if (name !== undefined) {
    if (name.length < 2 || name.length > 64) {
      res.status(400).json({ error: 'Project name must be between 2 and 64 characters.' });
      return;
    }
    project.name = name;
  }
  if (description !== undefined) {
    project.description = description.slice(0, 240);
  }
  if (spaFallback !== undefined) {
    project.spaFallback = spaFallback;
  }
  project.updatedAt = new Date().toISOString();

  logActivity(db, {
    userId: req.user!.id,
    action: 'project.updated',
    targetType: 'project',
    targetId: project.id,
    summary: `Updated project settings for "${project.name}"`,
    metadata: {},
  });
  await saveDb(db);

  res.json({ project: enrichProject(db, project, getRequestOrigin(req)) });
});

app.delete('/api/projects/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const projectIndex = db.projects.findIndex((p) => p.id === req.params.id);
  if (projectIndex === -1) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const project = db.projects[projectIndex];
  if (project.userId !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'You do not have permission to delete this project.' });
    return;
  }

  // Delete extracted site files from disk
  try {
    const projectSiteDir = path.join(SITES_DIR, project.userId, project.id);
    deleteDirectorySafe(projectSiteDir);
  } catch (err) {
    console.error('Failed to remove project files from disk:', err);
  }

  db.projects.splice(projectIndex, 1);
  db.deployments = db.deployments.filter((d) => d.projectId !== project.id);
  db.deploymentFiles = db.deploymentFiles.filter((f) => f.projectId !== project.id);
  db.domains = db.domains.filter((dom) => dom.projectId !== project.id);

  logActivity(db, {
    userId: req.user!.id,
    action: 'project.deleted',
    targetType: 'project',
    targetId: project.id,
    summary: `Deleted project "${project.name}" and all deployments`,
    metadata: { slug: project.slug },
  });
  await saveDb(db);

  res.json({ ok: true });
});

// Downloadable starter website ZIP (real JSZip archive for quick testing of the live pipeline)
app.get('/api/starter-zip', requireAuth, async (_req, res) => {
  const zip = new JSZip();
  zip.file(
    'index.html',
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Hello from GOG Deploy</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="shell">
    <div class="frame">
      <p class="eyebrow">Live Static Deployment</p>
      <h1>Published with GOG Deploy.</h1>
      <p class="lead">This page, stylesheet, and interactive script were extracted from your ZIP archive, validated, stored in versioned hosting, and served over a sandboxed origin.</p>
      <div class="actions">
        <button id="ping-btn" type="button">Check Timestamp</button>
        <span id="output" class="mono"></span>
      </div>
    </div>
  </main>
  <script src="./app.js"></script>
</body>
</html>`
  );
  zip.file(
    'styles.css',
    `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#E8E8E8;color:#141123;font-family:system-ui,-apple-system,sans-serif;padding:24px}.shell{max-width:680px;width:100%;background:#100C20;padding:18px;border-radius:36px;box-shadow:0 32px 80px rgba(16,12,32,.22)}.frame{background:#FCFCFC;border-radius:24px;padding:48px 40px}.eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#5D5B66;margin:0 0 12px}h1{font-size:clamp(2rem,4vw,3rem);font-weight:500;letter-spacing:-.03em;margin:0 0 16px}.lead{font-size:16px;line-height:1.65;color:#5D5B66;margin:0 0 32px}.actions{display:flex;align-items:center;gap:16px;flex-wrap:wrap}button{background:#100C20;color:#FCFCFC;border:none;border-radius:999px;padding:12px 24px;font-size:14px;font-weight:500;cursor:pointer;transition:background .18s ease,color .18s ease}button:hover{background:#F8EC9E;color:#100C20}.mono{font-family:ui-monospace,SFMono-Regular,monospace;font-size:13px;color:#5D5B66}`
  );
  zip.file(
    'app.js',
    `document.getElementById('ping-btn').addEventListener('click', function () {
  var out = document.getElementById('output');
  out.textContent = 'Client JS active · ' + new Date().toLocaleTimeString();
});`
  );
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="gog-starter-site.zip"');
  res.send(buffer);
});

// Upload ZIP & deploy to existing project
app.post(
  '/api/projects/:id/deploy',
  requireAuth,
  uploadLimiter,
  upload.single('archive'),
  async (req: AuthenticatedRequest, res) => {
    const db = loadDb();
    const user = req.user!;
    const plan = getUserPlan(db, user);
    const project = db.projects.find((p) => p.id === req.params.id);
    if (!project || (project.userId !== user.id && user.role !== 'admin')) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const file = req.file;
    if (!file || !file.buffer) {
      res.status(400).json({ error: 'Please select a .zip archive to upload.' });
      return;
    }

    const maxBytes = Math.max(plan.maxUploadBytes, db.platformConfig.maxUploadBytesDefault);
    if (file.buffer.length > maxBytes) {
      res.status(413).json({
        error: `Archive size exceeds your plan limit of ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      });
      return;
    }

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const depsThisMonth = db.deployments.filter(
      (d) => d.userId === user.id && new Date(d.createdAt).getTime() >= monthStart.getTime()
    ).length;
    if (depsThisMonth >= plan.deploymentLimitMonthly) {
      res.status(403).json({
        error: `Monthly deployment quota reached (${depsThisMonth}/${plan.deploymentLimitMonthly} on ${plan.name} plan).`,
      });
      return;
    }

    try {
      const deployment = await enqueueDeployment({
        project,
        userId: user.id,
        archiveBuffer: file.buffer,
        sourceFileName: file.originalname || 'website.zip',
        requestOrigin: getRequestOrigin(req),
      });
      res.status(202).json({ deployment });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to queue deployment.';
      res.status(500).json({ error: msg });
    }
  }
);

// Create project AND deploy in a single request
app.post(
  '/api/projects/create-and-deploy',
  requireAuth,
  uploadLimiter,
  upload.single('archive'),
  async (req: AuthenticatedRequest, res) => {
    const db = loadDb();
    const user = req.user!;
    const plan = getUserPlan(db, user);

    const ownedCount = db.projects.filter((p) => p.userId === user.id).length;
    if (ownedCount >= plan.projectLimit) {
      res.status(403).json({
        error: `Project limit reached (${ownedCount}/${plan.projectLimit} on ${plan.name} plan).`,
      });
      return;
    }

    const name = String(req.body?.name || '').trim();
    const slugInput = String(req.body?.slug || '').trim();
    const description = String(req.body?.description || '').trim().slice(0, 240);
    const spaFallback = req.body?.spaFallback === 'false' ? false : true;

    if (name.length < 2 || name.length > 64) {
      res.status(400).json({ error: 'Project name must be between 2 and 64 characters.' });
      return;
    }

    const slug = sanitizeSlug(slugInput || name);
    const slugCheck = isValidProjectSlug(slug);
    if (!slugCheck.ok) {
      res.status(400).json({ error: slugCheck.error });
      return;
    }
    if (db.projects.some((p) => p.slug === slug)) {
      res.status(409).json({
        error: `The URL slug "${slug}" is already in use. Try a unique slug.`,
      });
      return;
    }

    const file = req.file;
    if (!file || !file.buffer) {
      res.status(400).json({ error: 'Please attach a .zip archive containing your website.' });
      return;
    }

    const maxBytes = Math.max(plan.maxUploadBytes, db.platformConfig.maxUploadBytesDefault);
    if (file.buffer.length > maxBytes) {
      res.status(413).json({
        error: `Archive exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit.`,
      });
      return;
    }

    const now = new Date().toISOString();
    const project: ProjectRecord = {
      id: generateId('prj'),
      userId: user.id,
      name,
      slug,
      description,
      spaFallback,
      productionDeploymentId: null,
      frameworkHint: 'Processing...',
      createdAt: now,
      updatedAt: now,
    };
    db.projects.unshift(project);
    logActivity(db, {
      userId: user.id,
      action: 'project.created',
      targetType: 'project',
      targetId: project.id,
      summary: `Created project "${project.name}" (${project.slug})`,
      metadata: { slug: project.slug },
    });
    await saveDb(db);

    const deployment = await enqueueDeployment({
      project,
      userId: user.id,
      archiveBuffer: file.buffer,
      sourceFileName: file.originalname || 'website.zip',
      requestOrigin: getRequestOrigin(req),
    });

    res.status(202).json({
      project: enrichProject(db, project, getRequestOrigin(req)),
      deployment,
    });
  }
);

// --- DEPLOYMENTS ---

app.get('/api/deployments', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const projectMap = new Map(
    db.projects.filter((p) => p.userId === req.user!.id).map((p) => [p.id, p])
  );
  const deployments = db.deployments
    .filter((d) => d.userId === req.user!.id)
    .slice(0, 100)
    .map((d) => {
      const prj = projectMap.get(d.projectId);
      return {
        ...d,
        projectName: prj?.name || 'Unknown project',
        projectSlug: prj?.slug || '',
        isProduction: prj?.productionDeploymentId === d.id,
        logs: d.logs.slice(-5),
      };
    });
  res.json({ deployments });
});

app.get('/api/deployments/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const deployment = db.deployments.find((d) => d.id === req.params.id);
  if (!deployment || (deployment.userId !== req.user!.id && req.user!.role !== 'admin')) {
    res.status(404).json({ error: 'Deployment not found.' });
    return;
  }
  const project = db.projects.find((p) => p.id === deployment.projectId);
  const files = db.deploymentFiles
    .filter((f) => f.deploymentId === deployment.id)
    .map((f) => ({
      id: f.id,
      filePath: f.filePath,
      contentType: f.contentType,
      size: f.size,
    }));
  const siblings = db.deployments
    .filter((d) => d.projectId === deployment.projectId)
    .map((d) => ({
      id: d.id,
      version: d.version,
      status: d.status,
      createdAt: d.createdAt,
      publishedAt: d.publishedAt,
      fileCount: d.fileCount,
      storageSize: d.storageSize,
      isProduction: project?.productionDeploymentId === d.id,
    }));

  res.json({
    deployment: {
      ...deployment,
      isProduction: project?.productionDeploymentId === deployment.id,
    },
    project: project ? enrichProject(db, project, getRequestOrigin(req)) : null,
    files,
    versions: siblings,
  });
});

app.post('/api/deployments/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const dep = await cancelDeployment(
      String(req.params.id),
      req.user!.id,
      req.user!.role === 'admin'
    );
    res.json({ deployment: dep });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to cancel deployment.';
    res.status(400).json({ error: msg });
  }
});

app.post('/api/deployments/:id/rollback', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const deployment = db.deployments.find((d) => d.id === req.params.id);
  if (!deployment || (deployment.userId !== req.user!.id && req.user!.role !== 'admin')) {
    res.status(404).json({ error: 'Deployment not found.' });
    return;
  }
  if (deployment.status !== 'published') {
    res.status(400).json({ error: 'Only published deployments can be restored as production.' });
    return;
  }
  const project = db.projects.find((p) => p.id === deployment.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }

  try {
    const restored = await rollbackToDeployment({
      project,
      targetDeployment: deployment,
      actorUserId: req.user!.id,
      requestOrigin: getRequestOrigin(req),
    });
    res.json({ deployment: restored, project: enrichProject(db, project, getRequestOrigin(req)) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Rollback failed.';
    res.status(400).json({ error: msg });
  }
});

// --- CUSTOM DOMAINS ---

app.get('/api/domains', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const projectMap = new Map(
    db.projects.filter((p) => p.userId === req.user!.id).map((p) => [p.id, p])
  );
  const domains = db.domains
    .filter((d) => d.userId === req.user!.id)
    .map((d) => ({
      ...d,
      projectName: projectMap.get(d.projectId)?.name || 'Unknown project',
      projectSlug: projectMap.get(d.projectId)?.slug || '',
    }));
  res.json({ domains, baseDomain: db.platformConfig.baseDomain });
});

app.post('/api/domains', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  const projectId = String(req.body?.projectId || '');
  const normalized = normalizeDomain(String(req.body?.domain || ''));

  const project = db.projects.find((p) => p.id === projectId && p.userId === user.id);
  if (!project) {
    res.status(404).json({ error: 'Selected project not found.' });
    return;
  }
  if (!isValidDomain(normalized)) {
    res.status(400).json({ error: 'Enter a valid domain name such as example.com or www.example.com.' });
    return;
  }
  if (db.domains.some((d) => d.domain === normalized)) {
    res.status(409).json({ error: `Domain "${normalized}" is already registered on GOG Deploy.` });
    return;
  }

  const verificationToken = generateToken(16);
  const record = {
    id: generateId('dom'),
    projectId: project.id,
    userId: user.id,
    domain: normalized,
    isPrimary: !db.domains.some((d) => d.projectId === project.id),
    verificationToken,
    verificationStatus: 'pending' as const,
    sslStatus: 'pending' as const,
    lastCheckedAt: null,
    verificationError: null,
    dnsRecords: buildRequiredDnsRecords(normalized, verificationToken, db.platformConfig.baseDomain),
    createdAt: new Date().toISOString(),
  };

  db.domains.unshift(record);
  logActivity(db, {
    userId: user.id,
    action: 'domain.added',
    targetType: 'domain',
    targetId: record.id,
    summary: `Added custom domain ${normalized} to ${project.name}`,
    metadata: { projectId: project.id, domain: normalized },
  });
  await saveDb(db);

  res.status(201).json({ domain: record });
});

app.post('/api/domains/:id/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const domainRec = db.domains.find((d) => d.id === req.params.id && d.userId === req.user!.id);
  if (!domainRec) {
    res.status(404).json({ error: 'Domain not found.' });
    return;
  }

  const check = await verifyDomainDns(domainRec, db.platformConfig.baseDomain);
  domainRec.verificationStatus = check.status;
  domainRec.sslStatus = check.sslStatus;
  domainRec.lastCheckedAt = new Date().toISOString();
  domainRec.verificationError = check.status === 'verified' ? null : check.message;
  domainRec.dnsRecords = buildRequiredDnsRecords(
    domainRec.domain,
    domainRec.verificationToken,
    db.platformConfig.baseDomain
  );

  await saveDb(db);
  res.json({ domain: domainRec, check });
});

app.patch('/api/domains/:id/primary', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const target = db.domains.find((d) => d.id === req.params.id && d.userId === req.user!.id);
  if (!target) {
    res.status(404).json({ error: 'Domain not found.' });
    return;
  }
  for (const d of db.domains) {
    if (d.projectId === target.projectId) {
      d.isPrimary = d.id === target.id;
    }
  }
  await saveDb(db);
  res.json({ domain: target });
});

app.delete('/api/domains/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const idx = db.domains.findIndex((d) => d.id === req.params.id && d.userId === req.user!.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Domain not found.' });
    return;
  }
  const [removed] = db.domains.splice(idx, 1);
  logActivity(db, {
    userId: req.user!.id,
    action: 'domain.removed',
    targetType: 'domain',
    targetId: removed.id,
    summary: `Removed custom domain ${removed.domain}`,
    metadata: { domain: removed.domain },
  });
  await saveDb(db);
  res.json({ ok: true });
});

// --- TEAM ---

app.get('/api/team', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const members = db.teamMembers.filter((m) => m.ownerId === req.user!.id);
  res.json({ members, plan: getUserPlan(db, req.user!) });
});

app.post('/api/team', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  const plan = getUserPlan(db, user);
  const existing = db.teamMembers.filter((m) => m.ownerId === user.id);
  if (existing.length + 1 >= plan.teamMemberLimit) {
    res.status(403).json({
      error: `Team seat limit reached (${existing.length + 1}/${plan.teamMemberLimit} on ${plan.name} plan).`,
    });
    return;
  }
  const email = String(req.body?.email || '').toLowerCase().trim();
  const role = ['viewer', 'developer', 'admin'].includes(req.body?.role) ? req.body.role : 'developer';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Please provide a valid collaborator email address.' });
    return;
  }
  if (existing.some((m) => m.email === email)) {
    res.status(409).json({ error: 'This collaborator has already been invited.' });
    return;
  }

  const member = {
    id: generateId('tm'),
    ownerId: user.id,
    email,
    role,
    status: 'invited' as const,
    invitedAt: new Date().toISOString(),
  };
  db.teamMembers.push(member);
  logActivity(db, {
    userId: user.id,
    action: 'team.invited',
    targetType: 'team',
    targetId: member.id,
    summary: `Invited ${email} as ${role}`,
    metadata: { email, role },
  });
  await saveDb(db);
  res.status(201).json({ member });
});

app.delete('/api/team/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const idx = db.teamMembers.findIndex((m) => m.id === req.params.id && m.ownerId === req.user!.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Team member not found.' });
    return;
  }
  db.teamMembers.splice(idx, 1);
  await saveDb(db);
  res.json({ ok: true });
});

// --- NOTIFICATIONS & SETTINGS ---

app.get('/api/notifications', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const items = db.activityLogs.filter((a) => a.userId === req.user!.id).slice(0, 12);
  res.json({ notifications: items });
});

app.patch('/api/settings/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  const displayName = req.body?.displayName !== undefined ? String(req.body.displayName).trim() : undefined;
  const bio = req.body?.bio !== undefined ? String(req.body.bio).trim() : undefined;
  if (displayName !== undefined) {
    if (displayName.length < 2 || displayName.length > 80) {
      res.status(400).json({ error: 'Display name must be between 2 and 80 characters.' });
      return;
    }
    user.displayName = displayName;
  }
  if (bio !== undefined) {
    user.bio = bio.slice(0, 240);
  }
  user.updatedAt = new Date().toISOString();
  await saveDb(db);
  res.json({ user: toPublicUser(user) });
});

app.post('/api/settings/password', requireAuth, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = req.user!;
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 8) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }
  const ok = await verifyPassword(currentPassword, user.passwordHash);
  if (!ok) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }
  user.passwordHash = await hashPassword(newPassword);
  user.updatedAt = new Date().toISOString();
  await saveDb(db);
  res.json({ ok: true, message: 'Password changed successfully.' });
});

// --- ADMIN PANEL (RBAC PROTECTED) ---

app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
  const db = loadDb();
  const totalStorage = db.deployments
    .filter((d) => d.status === 'published')
    .reduce((sum, d) => sum + d.storageSize, 0);
  const thirtyDaysAgo = Date.now() - 1000 * 60 * 60 * 24 * 30;
  const activeUsers = db.users.filter(
    (u) => u.lastLoginAt && new Date(u.lastLoginAt).getTime() >= thirtyDaysAgo
  ).length;

  res.json({
    stats: {
      totalUsers: db.users.length,
      activeUsers,
      suspendedUsers: db.users.filter((u) => u.status === 'suspended').length,
      totalProjects: db.projects.length,
      totalDeployments: db.deployments.length,
      successfulDeployments: db.deployments.filter((d) => d.status === 'published').length,
      failedDeployments: db.deployments.filter((d) => d.status === 'failed').length,
      totalStorageBytes: totalStorage,
      totalDomains: db.domains.length,
      queue: getQueueStats(),
    },
    plans: db.plans,
    platformConfig: {
      paymentsEnabled: db.platformConfig.paymentsEnabled,
      smtpConfigured: db.platformConfig.smtpConfigured,
      baseDomain: db.platformConfig.baseDomain,
      publicSitesBaseUrl: db.platformConfig.publicSitesBaseUrl,
      maxUploadBytesDefault: db.platformConfig.maxUploadBytesDefault,
      maxFilesPerDeploymentDefault: db.platformConfig.maxFilesPerDeploymentDefault,
      registrationOpen: db.platformConfig.registrationOpen,
      maintenanceMode: db.platformConfig.maintenanceMode,
      updatedAt: db.platformConfig.updatedAt,
    },
    recentActivity: db.activityLogs.slice(0, 20),
    recentFailures: db.deployments
      .filter((d) => d.status === 'failed')
      .slice(0, 12)
      .map((d) => ({
        id: d.id,
        projectId: d.projectId,
        userId: d.userId,
        version: d.version,
        errorMessage: d.errorMessage,
        createdAt: d.createdAt,
      })),
  });
});

app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
  const db = loadDb();
  const users = db.users.map((u) => ({
    ...toPublicUser(u),
    projectCount: db.projects.filter((p) => p.userId === u.id).length,
    deploymentCount: db.deployments.filter((d) => d.userId === u.id).length,
    storageUsedBytes: getUserStorageUsed(db, u.id),
  }));
  res.json({ users });
});

app.patch('/api/admin/users/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const target = db.users.find((u) => u.id === req.params.id);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  if (req.body?.status === 'suspended' || req.body?.status === 'active') {
    if (target.id === req.user!.id && req.body.status === 'suspended') {
      res.status(400).json({ error: 'You cannot suspend your own administrator account.' });
      return;
    }
    target.status = req.body.status;
    if (target.status === 'suspended') {
      db.sessions = db.sessions.filter((s) => s.userId !== target.id);
    }
  }

  if (req.body?.planId && db.plans.some((p) => p.id === req.body.planId)) {
    target.planId = req.body.planId;
  }

  if (req.body?.role === 'user' || req.body?.role === 'admin') {
    if (target.id === req.user!.id && req.body.role !== 'admin') {
      res.status(400).json({ error: 'You cannot remove your own administrator role.' });
      return;
    }
    target.role = req.body.role;
  }

  target.updatedAt = new Date().toISOString();
  logActivity(db, {
    userId: req.user!.id,
    action: 'admin.user_updated',
    targetType: 'admin',
    targetId: target.id,
    summary: `Admin updated ${target.email} (${target.status}, ${target.planId}, ${target.role})`,
    metadata: { status: target.status, planId: target.planId, role: target.role },
  });
  await saveDb(db);

  res.json({ user: toPublicUser(target) });
});

app.patch('/api/admin/plans/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const plan = db.plans.find((p) => p.id === req.params.id);
  if (!plan) {
    res.status(404).json({ error: 'Plan not found.' });
    return;
  }

  if (typeof req.body?.priceMonthlyCents === 'number' && req.body.priceMonthlyCents >= 0) {
    plan.priceMonthlyCents = Math.floor(req.body.priceMonthlyCents);
  }
  if (typeof req.body?.projectLimit === 'number' && req.body.projectLimit >= 1) {
    plan.projectLimit = Math.floor(req.body.projectLimit);
  }
  if (typeof req.body?.storageLimitBytes === 'number' && req.body.storageLimitBytes >= 1024 * 1024) {
    plan.storageLimitBytes = Math.floor(req.body.storageLimitBytes);
  }
  if (typeof req.body?.deploymentLimitMonthly === 'number' && req.body.deploymentLimitMonthly >= 1) {
    plan.deploymentLimitMonthly = Math.floor(req.body.deploymentLimitMonthly);
  }
  plan.updatedAt = new Date().toISOString();

  logActivity(db, {
    userId: req.user!.id,
    action: 'admin.plan_updated',
    targetType: 'plan',
    targetId: plan.id,
    summary: `Updated plan configuration for ${plan.name}`,
    metadata: { projectLimit: plan.projectLimit, priceMonthlyCents: plan.priceMonthlyCents },
  });
  await saveDb(db);

  res.json({ plan });
});

app.patch('/api/admin/config', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  if (typeof req.body?.registrationOpen === 'boolean') {
    db.platformConfig.registrationOpen = req.body.registrationOpen;
  }
  if (typeof req.body?.maintenanceMode === 'boolean') {
    db.platformConfig.maintenanceMode = req.body.maintenanceMode;
  }
  if (typeof req.body?.maxUploadBytesDefault === 'number' && req.body.maxUploadBytesDefault >= 1024 * 1024) {
    db.platformConfig.maxUploadBytesDefault = Math.floor(req.body.maxUploadBytesDefault);
  }
  if (typeof req.body?.maxFilesPerDeploymentDefault === 'number' && req.body.maxFilesPerDeploymentDefault >= 10) {
    db.platformConfig.maxFilesPerDeploymentDefault = Math.floor(req.body.maxFilesPerDeploymentDefault);
  }
  db.platformConfig.updatedAt = new Date().toISOString();
  await saveDb(db);
  res.json({ platformConfig: db.platformConfig });
});

// Unknown API routes return clean JSON 404
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Global Multer / JSON error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Uploaded archive exceeds the maximum server upload limit.' });
      return;
    }
    res.status(400).json({ error: err.message });
    return;
  }
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

// Mount Vite in dev, static dist in production
async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GOG Deploy running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
