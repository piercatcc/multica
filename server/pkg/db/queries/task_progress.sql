-- name: ListRunningTaskProgress :many
-- Only the newest transcript event per visible run is needed. The existing
-- (task_id, seq) index lets the lateral lookup stop at the first match.
SELECT q.id, GREATEST(q.started_at, m.created_at)::timestamptz AS progress_at,
       COALESCE(m.type, 'started')::text AS event_type,
       COALESCE(m.seq, 0)::integer AS progress_seq
FROM agent_task_queue q
JOIN agent a ON a.id = q.agent_id
LEFT JOIN LATERAL (
    SELECT t.created_at, t.type, t.seq
    FROM task_message t
    WHERE t.task_id = q.id AND t.created_at >= q.started_at
      AND (t.type IN ('tool_use', 'tool_result')
        OR (t.type IN ('text', 'thinking', 'error') AND btrim(t.content) <> ''))
    ORDER BY t.seq DESC
    LIMIT 1
) m ON true
WHERE a.workspace_id = sqlc.arg(workspace_id)
  AND q.id = ANY(sqlc.arg(task_ids)::uuid[])
  AND q.status = 'running' AND q.started_at IS NOT NULL
  AND q.transcript_purged_at IS NULL
  AND (q.chat_session_id IS NULL OR EXISTS (
      SELECT 1 FROM chat_session c WHERE c.id = q.chat_session_id
        AND c.workspace_id = a.workspace_id AND c.creator_id = sqlc.arg(viewer_id)
  ));
