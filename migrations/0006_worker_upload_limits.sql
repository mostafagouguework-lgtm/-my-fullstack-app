-- Bound each archive to the Worker request-size ceiling while preserving plan tiers.
-- The Worker also enforces a 100 MB hard ceiling; expanded file bytes have a separate cap.
UPDATE plans
SET data_json = json_set(
      data_json,
      '$.maxUploadBytes',
      CASE slug
        WHEN 'free' THEN 26214400
        WHEN 'pro' THEN 52428800
        WHEN 'business' THEN 104857600
        ELSE MIN(COALESCE(json_extract(data_json, '$.maxUploadBytes'), 26214400), 104857600)
      END,
      '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ','now')
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');

UPDATE platform_config
SET data_json = json_set(data_json, '$.maxUploadBytesDefault', 26214400, '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 1;
