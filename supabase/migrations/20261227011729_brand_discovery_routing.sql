-- Optional routing extends the existing unique, brand-scoped discovery config.
-- Legacy feeds and scheduler state remain untouched. No new scheduler/pipeline.
ALTER TABLE public.idea_discovery_configs ADD COLUMN routing_config JSONB;
ALTER TABLE public.idea_discovery_configs ADD CONSTRAINT idea_discovery_routing_config_shape CHECK (
  routing_config IS NULL OR (
    jsonb_typeof(routing_config)='object' AND routing_config->>'version'='1'
    AND jsonb_typeof(routing_config->'niche')='string'
    AND jsonb_typeof(routing_config->'topicFilters')='array'
    AND jsonb_typeof(routing_config->'excludedTopics')='array'
    AND jsonb_typeof(routing_config->'sourceFamilies')='array'
    AND jsonb_array_length(routing_config->'sourceFamilies') BETWEEN 1 AND 6
    AND jsonb_array_length(routing_config->'topicFilters') BETWEEN 1 AND 12
    AND pg_column_size(routing_config)<=25000
    AND routing_config ?& ARRAY['version','niche','topicFilters','excludedTopics','sourceFamilies']
  )
);
-- The v3 tenant-integrity trigger already binds organization and brand. Existing
-- grants/RLS remain unchanged; authorization is still via strategist/org admin.
