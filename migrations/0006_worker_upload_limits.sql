-- Keep per-archive upload sizes within the Worker memory budget.
-- Account storage quotas remain plan-specific; only a single archive is capped.
UPDATE plans
SET data_json = json_set(data_json, '$.maxUploadBytes', 26214400, '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');

UPDATE platform_config
SET data_json = json_set(data_json, '$.maxUploadBytesDefault', 26214400, '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 1;
