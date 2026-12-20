export type UserRole = 'user' | 'admin';
export type UserStatus = 'active' | 'suspended';

export type DeploymentStatus =
  | 'queued'
  | 'uploading'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled';

export type DomainVerificationStatus = 'pending' | 'verified' | 'failed';
export type SslStatus = 'pending' | 'awaiting_edge_config' | 'active' | 'failed';

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  planId: string;
  emailVerified: boolean;
  avatarUrl: string | null;
  bio: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  planId: string;
  emailVerified: boolean;
  avatarUrl: string | null;
  bio: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string;
}

export interface TokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  type: 'email_verification' | 'password_reset';
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface PlanRecord {
  id: string;
  name: string;
  slug: 'free' | 'pro' | 'business';
  description: string;
  priceMonthlyCents: number;
  currency: string;
  projectLimit: number;
  storageLimitBytes: number;
  deploymentLimitMonthly: number;
  maxUploadBytes: number;
  maxFilesPerDeployment: number;
  teamMemberLimit: number;
  customDomainsAllowed: boolean;
  priorityQueue: boolean;
  highlighted: boolean;
  features: string[];
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  userId: string;
  name: string;
  slug: string;
  description: string;
  spaFallback: boolean;
  productionDeploymentId: string | null;
  frameworkHint: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stage: DeploymentStatus | 'validation' | 'rollback' | 'system';
  message: string;
}

export interface DeploymentRecord {
  id: string;
  projectId: string;
  userId: string;
  version: number;
  status: DeploymentStatus;
  publicUrl: string | null;
  versionUrl: string | null;
  sourceFileName: string;
  sourceArchiveBytes: number;
  fileCount: number;
  storageSize: number;
  errorMessage: string | null;
  logs: DeploymentLogEntry[];
  createdAt: string;
  startedAt: string | null;
  publishedAt: string | null;
  finishedAt: string | null;
  rolledBackFromId: string | null;
}

export interface DeploymentFileRecord {
  id: string;
  deploymentId: string;
  projectId: string;
  userId: string;
  objectKey: string;
  filePath: string;
  contentType: string;
  size: number;
  createdAt: string;
}

export interface DomainRecord {
  id: string;
  projectId: string;
  userId: string;
  domain: string;
  isPrimary: boolean;
  verificationToken: string;
  verificationStatus: DomainVerificationStatus;
  sslStatus: SslStatus;
  lastCheckedAt: string | null;
  verificationError: string | null;
  dnsRecords: {
    type: 'TXT' | 'CNAME' | 'A';
    name: string;
    value: string;
    purpose: string;
  }[];
  createdAt: string;
}

export interface TeamMemberRecord {
  id: string;
  ownerId: string;
  email: string;
  role: 'viewer' | 'developer' | 'admin';
  status: 'invited' | 'active';
  invitedAt: string;
}

export interface ActivityLogRecord {
  id: string;
  userId: string;
  action: string;
  targetType: 'auth' | 'project' | 'deployment' | 'domain' | 'team' | 'plan' | 'admin';
  targetId: string | null;
  summary: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface PlatformConfig {
  paymentsEnabled: boolean;
  smtpConfigured: boolean;
  baseDomain: string;
  publicSitesBaseUrl: string;
  maxUploadBytesDefault: number;
  maxFilesPerDeploymentDefault: number;
  registrationOpen: boolean;
  maintenanceMode: boolean;
  adminPasscodeClaimHash: string | null;
  updatedAt: string;
}

export interface DatabaseSchema {
  schemaVersion: number;
  users: UserRecord[];
  sessions: SessionRecord[];
  tokens: TokenRecord[];
  plans: PlanRecord[];
  projects: ProjectRecord[];
  deployments: DeploymentRecord[];
  deploymentFiles: DeploymentFileRecord[];
  domains: DomainRecord[];
  teamMembers: TeamMemberRecord[];
  activityLogs: ActivityLogRecord[];
  platformConfig: PlatformConfig;
}
