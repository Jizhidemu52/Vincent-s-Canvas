BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
INSERT INTO model_configs(provider_id,name,model_id,capabilities,concurrency_limit,enabled,created_by)
SELECT p.id,m.name,m.model_id,ARRAY['generate','edit','batch'],2,true,p.created_by
FROM providers p
CROSS JOIN (VALUES ('Nano Banana 3','gemini-nano-banana-3'),
  ('Nano Banana Pro','gemini-3-pro-image-preview-official')) AS m(name,model_id)
WHERE id='9567f5da-bb4d-4e4b-b680-c7184d00a001' AND protocol='apimart' AND enabled AND encrypted_credentials IS NOT NULL
  AND rtrim(base_url, '/') IN ('https://api.apib.ai/v1','https://api.apimart.ai/v1')
ON CONFLICT(provider_id,model_id) DO NOTHING;
SELECT id,model_id,enabled,concurrency_limit FROM model_configs
WHERE provider_id='9567f5da-bb4d-4e4b-b680-c7184d00a001'
  AND model_id IN ('gemini-nano-banana-3','gemini-3-pro-image-preview-official') ORDER BY model_id;
COMMIT;
