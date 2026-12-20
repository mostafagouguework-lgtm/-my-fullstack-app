-- Supports recovery of expired worker leases and ordered ready-job scans.
CREATE INDEX IF NOT EXISTS idx_deployment_jobs_lease
  ON deployment_jobs(status, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_deployment_jobs_ready
  ON deployment_jobs(status, available_at, created_at);
