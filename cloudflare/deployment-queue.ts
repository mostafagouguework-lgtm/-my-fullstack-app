import type { D1Database } from "./db";

export interface DeploymentJob {
  id: string;
  deployment_id: string;
  user_id: string;
  archive_object_key: string;
  request_origin: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  attempts: number;
  available_at: string;
  lease_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface QueueOptions {
  leaseSeconds?: number;
  maxAttempts?: number;
}

function isoAfter(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/**
 * Claims one available job with a time-limited lease. The conditional UPDATE is
 * the concurrency gate: simultaneous Workers may select the same candidate,
 * but only one can transition it to processing.
 */
export async function claimNextDeploymentJob(
  db: D1Database,
  options: QueueOptions = {}
): Promise<DeploymentJob | null> {
  const leaseSeconds = Math.max(30, Math.min(options.leaseSeconds ?? 180, 900));
  const maxAttempts = Math.max(1, Math.min(options.maxAttempts ?? 5, 20));
  const now = new Date().toISOString();
  const leaseUntil = isoAfter(leaseSeconds);

  // Do not leave a crashed job stuck in processing forever after exhausting retries.
  await db.batch([
    db.prepare(
      "UPDATE deployment_jobs SET status = 'failed', last_error = 'Worker lease expired after maximum attempts.', lease_expires_at = NULL, updated_at = ? WHERE status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ? AND attempts >= ?"
    ).bind(now, now, maxAttempts),
    db.prepare(
      "UPDATE deployments SET status = 'failed', data_json = json_set(data_json,'$.errorMessage','Worker lease expired after maximum attempts.','$.finishedAt',?) WHERE status IN ('queued','processing') AND id IN (SELECT deployment_id FROM deployment_jobs WHERE status='failed' AND last_error='Worker lease expired after maximum attempts.' AND updated_at=?)"
    ).bind(now,now)
  ]);

  const candidate = await db.prepare(
    `SELECT id FROM deployment_jobs
     WHERE attempts < ?
       AND ((status = 'queued' AND available_at <= ?)
         OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))
     ORDER BY available_at ASC, created_at ASC
     LIMIT 1`
  ).bind(maxAttempts, now, now).first<{ id: string }>();

  if (!candidate) return null;

  const result = await db.prepare(
    `UPDATE deployment_jobs
     SET status = 'processing',
         attempts = attempts + 1,
         lease_expires_at = ?,
         updated_at = ?
     WHERE id = ?
       AND attempts < ?
       AND ((status = 'queued' AND available_at <= ?)
         OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))`
  ).bind(leaseUntil, now, candidate.id, maxAttempts, now, now).run();

  if ((result.meta?.changes ?? 0) !== 1) return null;

  return db.prepare(
    "SELECT id, deployment_id, user_id, archive_object_key, request_origin, status, attempts, available_at, lease_expires_at, created_at, updated_at FROM deployment_jobs WHERE id = ? LIMIT 1"
  ).bind(candidate.id).first<DeploymentJob>();
}

/** Extend a lease only while the caller still owns a processing job. */
export async function extendDeploymentLease(
  db: D1Database,
  jobId: string,
  expectedAttempts: number,
  leaseSeconds = 180
): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await db.prepare(
    "UPDATE deployment_jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'processing' AND attempts = ? AND lease_expires_at > ?"
  ).bind(isoAfter(Math.max(30, Math.min(leaseSeconds, 900))), now, jobId, expectedAttempts, now).run();
  return (result.meta?.changes ?? 0) === 1;
}

/** Mark a successfully completed job; safe to call only for a leased job. */
export async function completeDeploymentJob(db: D1Database, jobId: string, expectedAttempts: number): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await db.prepare(
    "UPDATE deployment_jobs SET status = 'completed', lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'processing' AND attempts = ? AND lease_expires_at > ?"
  ).bind(now, jobId, expectedAttempts, now).run();
  return (result.meta?.changes ?? 0) === 1;
}

/** Retry with bounded exponential backoff; exhausted jobs become failed. */
export async function failDeploymentJob(
  db: D1Database,
  jobId: string,
  errorMessage: string,
  expectedAttempts: number,
  maxAttempts = 5
): Promise<"requeued" | "failed" | "not_owned"> {
  const now = new Date().toISOString();
  const job = await db.prepare(
    "SELECT attempts FROM deployment_jobs WHERE id = ? AND status = 'processing' AND attempts = ? LIMIT 1"
  ).bind(jobId, expectedAttempts).first<{ attempts: number }>();
  if (!job) return "not_owned";

  if (job.attempts >= Math.max(1, maxAttempts)) {
    const result = await db.prepare(
      "UPDATE deployment_jobs SET status = 'failed', last_error = ?, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'processing' AND attempts = ?"
    ).bind(errorMessage.slice(0, 1000), now, jobId, expectedAttempts).run();
    return (result.meta?.changes ?? 0) === 1 ? "failed" : "not_owned";
  }

  const delaySeconds = Math.min(300, 5 * (2 ** Math.max(0, job.attempts - 1)));
  const availableAt = isoAfter(delaySeconds);
  const result = await db.prepare(
    "UPDATE deployment_jobs SET status = 'queued', last_error = ?, available_at = ?, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'processing' AND attempts = ?"
  ).bind(errorMessage.slice(0, 1000), availableAt, now, jobId, expectedAttempts).run();
  return (result.meta?.changes ?? 0) === 1 ? "requeued" : "not_owned";
}

export async function cancelQueuedDeploymentJob(db: D1Database, jobId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await db.prepare(
    "UPDATE deployment_jobs SET status = 'cancelled', lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'queued'"
  ).bind(now, jobId).run();
  return (result.meta?.changes ?? 0) === 1;
}
