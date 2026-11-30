-- 101_memory_topic.sql: OrgMemory.topic is a real column (it used to live only in a hidden "topic:<topic>" badge).
-- Idempotent. Backfills the column from the badge for rows that don't have it yet, and indexes it for
-- supersede (lib/memory/extract.ts applySupersede: same workspace, same topic) and decision history
-- (lib/memory/search.ts decisionHistory).
UPDATE org_memories m
SET topic = t.topic
FROM (
  SELECT DISTINCT ON (om.id) om.id, substring(b FROM 7) AS topic
  FROM org_memories om,
       jsonb_array_elements_text(CASE WHEN jsonb_typeof(om.badges) = 'array' THEN om.badges ELSE '[]'::jsonb END) AS b
  WHERE om.topic IS NULL AND b LIKE 'topic:%' AND length(substring(b FROM 7)) >= 2
  ORDER BY om.id
) t
WHERE m.id = t.id AND m.topic IS NULL;

CREATE INDEX IF NOT EXISTS idx_org_memories_topic
  ON org_memories (workspace_id, topic) WHERE topic IS NOT NULL;
