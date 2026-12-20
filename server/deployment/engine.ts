import fs from 'node:fs';
import path from 'node:path';
import {
  deleteDirectorySafe,
  getDeploymentDiskDir,
  getUserPlan,
  getUserStorageUsed,
  loadDb,
  logActivity,
  saveDb,
} from '../db.ts';
import { generateId } from '../security/crypto.ts';
import { safeResolveWithinBase, validateAndInspectZip } from '../security/zip.ts';
import type { DeploymentFileRecord, DeploymentRecord, ProjectRecord } from '../types.ts';

interface QueuedJob {
  deploymentId: string;
  archiveBuffer: Buffer;
  requestOrigin: string;
  cancelled: boolean;
}

const jobQueue: QueuedJob[] = [];
const activeJobs = new Map<string, QueuedJob>();
let workerRunning = false;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildPublicUrls(
  project: ProjectRecord,
  version: number,
  requestOrigin: string
): { publicUrl: string; versionUrl: string } {
  const db = loadDb();
  const baseDomain = db.platformConfig.baseDomain.trim();
  const customSiteBase = db.platformConfig.publicSitesBaseUrl.trim().replace(/\/$/, '');

  if (baseDomain) {
    return {
      publicUrl: `https://${project.slug}.${baseDomain}/`,
      versionUrl: `${customSiteBase || requestOrigin.replace(/\/$/, '')}/sites/${project.slug}/v/${version}/`,
    };
  }

  const origin = (customSiteBase || requestOrigin).replace(/\/$/, '');
  return {
    publicUrl: `${origin}/sites/${project.slug}/`,
    versionUrl: `${origin}/sites/${project.slug}/v/${version}/`,
  };
}

function appendLog(
  deployment: DeploymentRecord,
  level: 'info' | 'warn' | 'error' | 'success',
  stage: DeploymentRecord['status'] | 'validation' | 'rollback' | 'system',
  message: string
): void {
  deployment.logs.push({
    timestamp: new Date().toISOString(),
    level,
    stage,
    message,
  });
}

export function getQueueStats(): { queued: number; active: number; totalProcessed: number } {
  const db = loadDb();
  return {
    queued: jobQueue.filter((j) => !j.cancelled).length,
    active: activeJobs.size,
    totalProcessed: db.deployments.filter((d) =>
      d.status === 'published' || d.status === 'failed' || d.status === 'cancelled'
    ).length,
  };
}

export async function enqueueDeployment(params: {
  project: ProjectRecord;
  userId: string;
  archiveBuffer: Buffer;
  sourceFileName: string;
  requestOrigin: string;
}): Promise<DeploymentRecord> {
  const db = loadDb();
  const user = db.users.find((u) => u.id === params.userId);
  if (!user) throw new Error('User account not found.');

  const existingProjectDeps = db.deployments.filter((d) => d.projectId === params.project.id);
  const nextVersion = existingProjectDeps.reduce((max, d) => Math.max(max, d.version), 0) + 1;

  const deployment: DeploymentRecord = {
    id: generateId('dep'),
    projectId: params.project.id,
    userId: params.userId,
    version: nextVersion,
    status: 'queued',
    publicUrl: null,
    versionUrl: null,
    sourceFileName: params.sourceFileName.slice(0, 180),
    sourceArchiveBytes: params.archiveBuffer.length,
    fileCount: 0,
    storageSize: 0,
    errorMessage: null,
    logs: [],
    createdAt: new Date().toISOString(),
    startedAt: null,
    publishedAt: null,
    finishedAt: null,
    rolledBackFromId: null,
  };

  appendLog(
    deployment,
    'info',
    'queued',
    `Deployment v${nextVersion} created for "${params.project.name}" (${params.sourceFileName}, ${(params.archiveBuffer.length / 1024).toFixed(1)} KB).`
  );
  appendLog(deployment, 'info', 'queued', 'Added job to GOG Deploy processing queue.');

  db.deployments.unshift(deployment);
  params.project.updatedAt = new Date().toISOString();

  logActivity(db, {
    userId: params.userId,
    action: 'deployment.queued',
    targetType: 'deployment',
    targetId: deployment.id,
    summary: `Queued deployment v${nextVersion} for ${params.project.name}`,
    metadata: {
      projectId: params.project.id,
      version: nextVersion,
      archiveBytes: params.archiveBuffer.length,
    },
  });

  await saveDb(db);

  const job: QueuedJob = {
    deploymentId: deployment.id,
    archiveBuffer: params.archiveBuffer,
    requestOrigin: params.requestOrigin,
    cancelled: false,
  };
  jobQueue.push(job);
  void kickQueueWorker();

  return deployment;
}

export async function cancelDeployment(deploymentId: string, userId: string, isAdmin = false): Promise<DeploymentRecord> {
  const db = loadDb();
  const deployment = db.deployments.find((d) => d.id === deploymentId);
  if (!deployment) throw new Error('Deployment not found.');
  if (!isAdmin && deployment.userId !== userId) throw new Error('Not authorized to cancel this deployment.');

  if (deployment.status === 'published' || deployment.status === 'failed' || deployment.status === 'cancelled') {
    throw new Error(`Deployment is already ${deployment.status} and cannot be cancelled.`);
  }

  const queued = jobQueue.find((j) => j.deploymentId === deploymentId);
  if (queued) queued.cancelled = true;
  const active = activeJobs.get(deploymentId);
  if (active) active.cancelled = true;

  deployment.status = 'cancelled';
  deployment.finishedAt = new Date().toISOString();
  deployment.errorMessage = 'Deployment cancelled by user.';
  appendLog(deployment, 'warn', 'cancelled', 'Cancellation requested. Deployment aborted safely.');

  await saveDb(db);
  return deployment;
}

async function kickQueueWorker(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;

  try {
    while (jobQueue.length > 0) {
      const job = jobQueue.shift();
      if (!job) continue;
      if (job.cancelled) continue;
      await processJob(job);
    }
  } finally {
    workerRunning = false;
    if (jobQueue.length > 0) {
      void kickQueueWorker();
    }
  }
}

async function processJob(job: QueuedJob): Promise<void> {
  const db = loadDb();
  const deployment = db.deployments.find((d) => d.id === job.deploymentId);
  if (!deployment || deployment.status === 'cancelled') return;

  const project = db.projects.find((p) => p.id === deployment.projectId);
  const user = db.users.find((u) => u.id === deployment.userId);
  if (!project || !user) {
    deployment.status = 'failed';
    deployment.errorMessage = 'Project or account no longer exists.';
    deployment.finishedAt = new Date().toISOString();
    appendLog(deployment, 'error', 'failed', deployment.errorMessage);
    await saveDb(db);
    return;
  }

  activeJobs.set(job.deploymentId, job);
  const plan = getUserPlan(db, user);
  const targetDir = getDeploymentDiskDir(deployment);

  try {
    // Stage 1: Uploading / receiving archive
    deployment.status = 'uploading';
    deployment.startedAt = new Date().toISOString();
    appendLog(deployment, 'info', 'uploading', 'Verifying archive integrity and magic byte signatures...');
    await saveDb(db);
    await wait(220);

    if (job.cancelled || (deployment.status as string) === 'cancelled') {
      throw new Error('__CANCELLED__');
    }

    // Stage 2: Processing & hardened extraction validation
    deployment.status = 'processing';
    appendLog(deployment, 'info', 'processing', 'Inspecting archive entries (ZIP Slip, ZIP bomb, file type security checks)...');
    await saveDb(db);

    const extracted = await validateAndInspectZip(job.archiveBuffer, {
      maxArchiveBytes: Math.max(plan.maxUploadBytes, db.platformConfig.maxUploadBytesDefault),
      maxExtractedBytes: Math.max(plan.maxUploadBytes * 3, 50 * 1024 * 1024),
      maxFiles: Math.max(plan.maxFilesPerDeployment, db.platformConfig.maxFilesPerDeploymentDefault),
    });

    if (extracted.strippedPrefix) {
      appendLog(
        deployment,
        'info',
        'validation',
        `Detected single wrapper folder "${extracted.strippedPrefix}/" and normalized root directory.`
      );
    }
    if (extracted.skippedFiles.length > 0) {
      appendLog(
        deployment,
        'info',
        'validation',
        `Skipped ${extracted.skippedFiles.length} OS metadata file(s) (e.g. __MACOSX, .DS_Store).`
      );
    }

    // Quota check before writing extracted files
    const usedBytes = getUserStorageUsed(db, user.id);
    if (usedBytes + extracted.totalBytes > plan.storageLimitBytes) {
      const limitMb = (plan.storageLimitBytes / (1024 * 1024)).toFixed(0);
      const neededMb = ((usedBytes + extracted.totalBytes) / (1024 * 1024)).toFixed(1);
      throw new Error(
        `Storage quota exceeded (${neededMb} MB / ${limitMb} MB on ${plan.name} plan). Delete older projects or upgrade your plan.`
      );
    }

    if (job.cancelled || (deployment.status as string) === 'cancelled') {
      throw new Error('__CANCELLED__');
    }

    // Stage 3: Write files atomically to versioned storage directory
    appendLog(
      deployment,
      'info',
      'processing',
      `Writing ${extracted.files.length} validated asset(s) (${(extracted.totalBytes / 1024).toFixed(1)} KB) to versioned storage...`
    );

    fs.mkdirSync(targetDir, { recursive: true });
    const fileRecords: DeploymentFileRecord[] = [];
    const now = new Date().toISOString();

    for (const file of extracted.files) {
      if (job.cancelled) {
        throw new Error('__CANCELLED__');
      }
      const destPath = safeResolveWithinBase(targetDir, file.relativePath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, file.content);

      fileRecords.push({
        id: generateId('file'),
        deploymentId: deployment.id,
        projectId: project.id,
        userId: user.id,
        objectKey: `${user.id}/${project.id}/${deployment.id}/${file.relativePath}`,
        filePath: file.relativePath,
        contentType: file.contentType,
        size: file.size,
        createdAt: now,
      });
    }

    // Stage 4: Verify entry point actually exists on disk before publishing
    const indexOnDisk = safeResolveWithinBase(targetDir, 'index.html');
    const indexStats = fs.statSync(indexOnDisk);
    if (!indexStats.isFile()) {
      throw new Error('Entry point verification failed: index.html could not be read from storage.');
    }

    await wait(240);

    // Stage 5: Commit records & atomically switch production pointer
    const urls = buildPublicUrls(project, deployment.version, job.requestOrigin);
    db.deploymentFiles.push(...fileRecords);

    deployment.fileCount = fileRecords.length;
    deployment.storageSize = extracted.totalBytes;
    deployment.publicUrl = urls.publicUrl;
    deployment.versionUrl = urls.versionUrl;
    deployment.status = 'published';
    deployment.publishedAt = new Date().toISOString();
    deployment.finishedAt = deployment.publishedAt;

    project.productionDeploymentId = deployment.id;
    project.frameworkHint = extracted.detectedFramework;
    project.updatedAt = deployment.publishedAt;

    appendLog(deployment, 'success', 'published', `Entry point verified (index.html, ${indexStats.size} bytes).`);
    appendLog(deployment, 'info', 'published', `Detected output format: ${extracted.detectedFramework}.`);
    appendLog(deployment, 'success', 'published', `Deployment v${deployment.version} is now live at ${urls.publicUrl}`);

    logActivity(db, {
      userId: user.id,
      action: 'deployment.published',
      targetType: 'deployment',
      targetId: deployment.id,
      summary: `Published v${deployment.version} of ${project.name} (${fileRecords.length} files)`,
      metadata: {
        projectId: project.id,
        version: deployment.version,
        fileCount: fileRecords.length,
        storageSize: extracted.totalBytes,
        url: urls.publicUrl,
      },
    });

    await saveDb(db);
  } catch (err) {
    // Clean up any partial files written for this failed/cancelled attempt
    try {
      deleteDirectorySafe(targetDir);
    } catch {
      // ignore cleanup failures
    }

    if (err instanceof Error && err.message === '__CANCELLED__') {
      deployment.status = 'cancelled';
      deployment.errorMessage = 'Deployment cancelled by user.';
      deployment.finishedAt = new Date().toISOString();
      appendLog(deployment, 'warn', 'cancelled', 'Deployment stopped and partial artifacts removed.');
    } else {
      const msg = err instanceof Error ? err.message : 'Unexpected deployment processing failure.';
      deployment.status = 'failed';
      deployment.errorMessage = msg;
      deployment.finishedAt = new Date().toISOString();
      appendLog(deployment, 'error', 'failed', msg);

      logActivity(db, {
        userId: user.id,
        action: 'deployment.failed',
        targetType: 'deployment',
        targetId: deployment.id,
        summary: `Deployment v${deployment.version} failed for ${project.name}`,
        metadata: { projectId: project.id, error: msg.slice(0, 240) },
      });
    }

    await saveDb(db);
  } finally {
    activeJobs.delete(job.deploymentId);
  }
}

export async function rollbackToDeployment(params: {
  project: ProjectRecord;
  targetDeployment: DeploymentRecord;
  actorUserId: string;
  requestOrigin: string;
}): Promise<DeploymentRecord> {
  const db = loadDb();
  const targetDir = getDeploymentDiskDir(params.targetDeployment);
  const indexFile = safeResolveWithinBase(targetDir, 'index.html');
  if (!fs.existsSync(indexFile)) {
    throw new Error('Selected version files are no longer available on storage.');
  }

  const urls = buildPublicUrls(params.project, params.targetDeployment.version, params.requestOrigin);
  params.project.productionDeploymentId = params.targetDeployment.id;
  params.project.updatedAt = new Date().toISOString();
  params.targetDeployment.publicUrl = urls.publicUrl;
  params.targetDeployment.versionUrl = urls.versionUrl;
  appendLog(
    params.targetDeployment,
    'success',
    'rollback',
    `Production pointer rolled back to version v${params.targetDeployment.version}.`
  );

  logActivity(db, {
    userId: params.actorUserId,
    action: 'deployment.rollback',
    targetType: 'deployment',
    targetId: params.targetDeployment.id,
    summary: `Rolled back ${params.project.name} to version v${params.targetDeployment.version}`,
    metadata: {
      projectId: params.project.id,
      version: params.targetDeployment.version,
    },
  });

  await saveDb(db);
  return params.targetDeployment;
}
