import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityLogRecord,
  DatabaseSchema,
  DeploymentRecord,
  PlanRecord,
  PublicUser,
  UserRecord,
} from './types.ts';
import { generateId } from './security/crypto.ts';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const DB_FILE = path.join(DATA_DIR, 'db.json');
export const SITES_DIR = path.join(DATA_DIR, 'sites');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

function buildDefaultPlans(): PlanRecord[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'plan_free',
      name: 'Free',
      slug: 'free',
      description: 'For personal sites, prototypes, and quick static launches.',
      priceMonthlyCents: 0,
      currency: 'USD',
      projectLimit: 3,
      storageLimitBytes: 100 * 1024 * 1024, // 100 MB
      deploymentLimitMonthly: 50,
      maxUploadBytes: 25 * 1024 * 1024, // 25 MB
      maxFilesPerDeployment: 300,
      teamMemberLimit: 1,
      customDomainsAllowed: false,
      priorityQueue: false,
      highlighted: false,
      features: [
        'Up to 3 active projects',
        '100 MB total asset storage',
        'Standard deployment queue',
        'Public GOG Deploy URL',
        'Version history & rollback',
      ],
      updatedAt: now,
    },
    {
      id: 'plan_pro',
      name: 'Pro',
      slug: 'pro',
      description: 'For freelancers, creators, and growing web applications.',
      priceMonthlyCents: 1900,
      currency: 'USD',
      projectLimit: 25,
      storageLimitBytes: 2 * 1024 * 1024 * 1024, // 2 GB
      deploymentLimitMonthly: 500,
      maxUploadBytes: 50 * 1024 * 1024, // 50 MB
      maxFilesPerDeployment: 1000,
      teamMemberLimit: 5,
      customDomainsAllowed: true,
      priorityQueue: true,
      highlighted: true,
      features: [
        'Up to 25 active projects',
        '2 GB total asset storage',
        'Priority deployment queue',
        'Custom domain verification',
        'Up to 5 team collaborators',
      ],
      updatedAt: now,
    },
    {
      id: 'plan_business',
      name: 'Business',
      slug: 'business',
      description: 'For teams managing production sites and client deployments.',
      priceMonthlyCents: 5900,
      currency: 'USD',
      projectLimit: 100,
      storageLimitBytes: 20 * 1024 * 1024 * 1024, // 20 GB
      deploymentLimitMonthly: 2500,
      maxUploadBytes: 100 * 1024 * 1024, // 100 MB
      maxFilesPerDeployment: 3000,
      teamMemberLimit: 25,
      customDomainsAllowed: true,
      priorityQueue: true,
      highlighted: false,
      features: [
        'Up to 100 active projects',
        '20 GB total asset storage',
        'Dedicated priority queue',
        'Unlimited custom domains',
        'Full audit history & priority support',
      ],
      updatedAt: now,
    },
  ];
}

function createInitialDb(): DatabaseSchema {
  const now = new Date().toISOString();
  const maxUploadMb = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 25));
  return {
    schemaVersion: 1,
    users: [],
    sessions: [],
    tokens: [],
    plans: buildDefaultPlans(),
    projects: [],
    deployments: [],
    deploymentFiles: [],
    domains: [],
    teamMembers: [],
    activityLogs: [],
    platformConfig: {
      paymentsEnabled: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
      smtpConfigured: Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim()),
      baseDomain: (process.env.BASE_DOMAIN || '').trim(),
      publicSitesBaseUrl: (process.env.PUBLIC_SITES_BASE_URL || '').trim(),
      maxUploadBytesDefault: maxUploadMb * 1024 * 1024,
      maxFilesPerDeploymentDefault: 500,
      registrationOpen: true,
      maintenanceMode: false,
      adminPasscodeClaimHash: null,
      updatedAt: now,
    },
  };
}

function ensureDirectories(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SITES_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

let cachedDb: DatabaseSchema | null = null;
let writeQueue: Promise<void> = Promise.resolve();

export function loadDb(): DatabaseSchema {
  if (cachedDb) {
    // Keep live env flags accurate on read
    cachedDb.platformConfig.paymentsEnabled = Boolean(process.env.STRIPE_SECRET_KEY?.trim());
    cachedDb.platformConfig.smtpConfigured = Boolean(
      process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim()
    );
    cachedDb.platformConfig.baseDomain = (process.env.BASE_DOMAIN || cachedDb.platformConfig.baseDomain || '').trim();
    cachedDb.platformConfig.publicSitesBaseUrl = (
      process.env.PUBLIC_SITES_BASE_URL ||
      cachedDb.platformConfig.publicSitesBaseUrl ||
      ''
    ).trim();
    return cachedDb;
  }

  ensureDirectories();
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DatabaseSchema>;
      const base = createInitialDb();
      cachedDb = {
        ...base,
        ...parsed,
        plans: parsed.plans && parsed.plans.length > 0 ? parsed.plans : base.plans,
        platformConfig: {
          ...base.platformConfig,
          ...(parsed.platformConfig ?? {}),
        },
      };
      return cachedDb;
    } catch {
      const backupPath = `${DB_FILE}.corrupt.${Date.now()}`;
      fs.copyFileSync(DB_FILE, backupPath);
      cachedDb = createInitialDb();
      persistDbSync(cachedDb);
      return cachedDb;
    }
  }

  cachedDb = createInitialDb();
  persistDbSync(cachedDb);
  return cachedDb;
}

function persistDbSync(db: DatabaseSchema): void {
  ensureDirectories();
  const tmpFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

export function saveDb(db: DatabaseSchema): Promise<void> {
  cachedDb = db;
  writeQueue = writeQueue
    .then(() => {
      persistDbSync(db);
    })
    .catch((err) => {
      console.error('Database write error:', err);
    });
  return writeQueue;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    planId: user.planId,
    emailVerified: user.emailVerified,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

export function getUserPlan(db: DatabaseSchema, user: UserRecord): PlanRecord {
  return db.plans.find((p) => p.id === user.planId) ?? db.plans[0];
}

export function getUserStorageUsed(db: DatabaseSchema, userId: string): number {
  let total = 0;
  for (const dep of db.deployments) {
    if (dep.userId === userId && dep.status === 'published') {
      total += dep.storageSize;
    }
  }
  return total;
}

export function getProjectStorageUsed(db: DatabaseSchema, projectId: string): number {
  let total = 0;
  for (const dep of db.deployments) {
    if (dep.projectId === projectId && dep.status === 'published') {
      total += dep.storageSize;
    }
  }
  return total;
}

export function logActivity(
  db: DatabaseSchema,
  entry: Omit<ActivityLogRecord, 'id' | 'createdAt'>
): ActivityLogRecord {
  const record: ActivityLogRecord = {
    id: generateId('act'),
    ...entry,
    createdAt: new Date().toISOString(),
  };
  db.activityLogs.unshift(record);
  if (db.activityLogs.length > 2000) {
    db.activityLogs.length = 2000;
  }
  return record;
}

export function getDeploymentDiskDir(deployment: Pick<DeploymentRecord, 'userId' | 'projectId' | 'id'>): string {
  return path.join(SITES_DIR, deployment.userId, deployment.projectId, deployment.id);
}

export function deleteDirectorySafe(dirPath: string): void {
  const resolvedBase = path.resolve(SITES_DIR);
  const resolvedTarget = path.resolve(dirPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Refused to delete directory outside sites storage root.');
  }
  if (fs.existsSync(resolvedTarget)) {
    fs.rmSync(resolvedTarget, { recursive: true, force: true });
  }
}

export function isAdminConfigured(): boolean {
  const db = loadDb();
  if (process.env.ADMIN_PASSCODE?.trim()) return true;
  if (db.platformConfig.adminPasscodeClaimHash) return true;
  return db.users.some((u) => u.role === 'admin');
}

export function cleanExpiredRecords(db: DatabaseSchema): boolean {
  const now = Date.now();
  const prevSessions = db.sessions.length;
  db.sessions = db.sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
  const prevTokens = db.tokens.length;
  db.tokens = db.tokens.filter((t) => !t.usedAt && new Date(t.expiresAt).getTime() > now);
  return db.sessions.length !== prevSessions || db.tokens.length !== prevTokens;
}
