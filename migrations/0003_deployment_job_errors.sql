-- Preserve a concise diagnostic when a durable deployment job fails.
ALTER TABLE deployment_jobs ADD COLUMN last_error TEXT;
