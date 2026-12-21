-- Each deployment may contain only one row for a normalized file path.
-- The deployment API validates case-folded collisions before publishing.
CREATE UNIQUE INDEX IF NOT EXISTS idx_deployment_files_unique_path
ON deployment_files(deployment_id, file_path);
