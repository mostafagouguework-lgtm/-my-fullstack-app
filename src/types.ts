export type UserRole = 'user' | 'admin';
export type UserStatus = 'active' | 'suspended';

export type DeploymentStatus =
  | 'queued'
  | 'uploading'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled';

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

export interface PublicConfig {
  paymentsEnabled: boolean;
  smtpConfigured: boolean;
  baseDomain: string;
  publicSitesBaseUrl: string;
  registrationOpen: boolean;
  maintenanceMode: boolean;
  maxUploadBytesDefault: number;
  adminConfigured: boolean;
  hasEnvAdminPasscode: boolean;
  hasAdminUser: boolean;
}

export interface DeploymentLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stage: DeploymentStatus | 'validation' | 'rollback' | 'system';
  message: string;
}

export interface DeploymentSummary {
  id: string;
  projectId: string;
  projectName?: string;
  projectSlug?: string;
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
  logs?: DeploymentLogEntry[];
  createdAt: string;
  startedAt: string | null;
  publishedAt: string | null;
  finishedAt: string | null;
  isProduction?: boolean;
}

export interface ProjectSummary {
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
  deploymentCount: number;
  storageUsedBytes: number;
  productionUrl: string | null;
  domainsCount: number;
  latestDeployment: {
    id: string;
    version: number;
    status: DeploymentStatus;
    createdAt: string;
    publishedAt: string | null;
    errorMessage: string | null;
    publicUrl: string | null;
    fileCount: number;
    storageSize: number;
  } | null;
}

export interface DeploymentFile {
  id: string;
  filePath: string;
  contentType: string;
  size: number;
}

export interface DomainRecord {
  id: string;
  projectId: string;
  projectName?: string;
  projectSlug?: string;
  domain: string;
  isPrimary: boolean;
  verificationToken: string;
  verificationStatus: 'pending' | 'verified' | 'failed';
  sslStatus: 'pending' | 'awaiting_edge_config' | 'active' | 'failed';
  lastCheckedAt: string | null;
  verificationError: string | null;
  cloudflareVerificationErrors?: string[];
  dnsRecords: {
    type: 'TXT' | 'CNAME' | 'A' | 'HTTP';
    name: string;
    value: string;
    purpose: string;
  }[];
  createdAt: string;
}

export interface TeamMember {
  id: string;
  ownerId: string;
  email: string;
  role: 'viewer' | 'developer' | 'admin';
  status: 'invited' | 'active';
  invitedAt: string;
}

export interface ActivityLog {
  id: string;
  userId: string;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface DashboardOverviewData {
  stats: {
    totalProjects: number;
    projectLimit: number;
    successfulDeployments: number;
    failedDeployments: number;
    totalDeployments: number;
    storageUsedBytes: number;
    storageLimitBytes: number;
    domainsCount: number;
  };
  chartData: { date: string; published: number; failed: number }[];
  recentDeployments: DeploymentSummary[];
  recentActivity: ActivityLog[];
  plan: PlanRecord;
}

export type AppRoute =
  | 'landing'
  | 'docs'
  | 'login'
  | 'register'
  | 'forgot-password'
  | 'reset-password'
  | 'verify-email'
  | 'dashboard';

export type DashboardTab =
  | 'overview'
  | 'projects'
  | 'new-deployment'
  | 'deployments'
  | 'deployment-detail'
  | 'project-detail'
  | 'domains'
  | 'team'
  | 'settings'
  | 'docs'
  | 'admin';
