-- name: ListQuickActions :many
-- Match only the creator, including for historical public actions.
SELECT * FROM quick_action
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND (sqlc.arg('include_archived')::bool OR status = 'active')
  AND created_by_id = sqlc.arg('viewer_id')::uuid
ORDER BY use_count DESC, LOWER(name) ASC;

-- name: GetQuickAction :one
SELECT * FROM quick_action
WHERE id = $1 AND workspace_id = $2;

-- name: CountActiveQuickActions :one
SELECT COUNT(*) FROM quick_action
WHERE workspace_id = $1 AND status = 'active';

-- name: CreateQuickAction :one
INSERT INTO quick_action (
    workspace_id, name, description, assignee_type, assignee_id, prompt,
    visibility, created_by_type, created_by_id
) VALUES (
    sqlc.arg('workspace_id')::uuid,
    sqlc.arg('name')::text,
    sqlc.arg('description')::text,
    sqlc.arg('assignee_type')::text,
    sqlc.arg('assignee_id')::uuid,
    sqlc.arg('prompt')::text,
    sqlc.arg('visibility')::text,
    sqlc.arg('created_by_type')::text,
    sqlc.arg('created_by_id')::uuid
)
RETURNING *;

-- name: UpdateQuickAction :one
-- COALESCE-on-narg partial update: an omitted field keeps its stored value.
-- The handler resolves the resulting assignee pair and writes both columns.
-- A supplied type also permits clearing the UUID for a targetless action.
UPDATE quick_action SET
    name = COALESCE(sqlc.narg('name'), name),
    description = COALESCE(sqlc.narg('description'), description),
    assignee_type = COALESCE(sqlc.narg('assignee_type'), assignee_type),
    assignee_id = CASE WHEN sqlc.narg('assignee_type')::text IS NOT NULL
        THEN sqlc.narg('assignee_id')::uuid ELSE assignee_id END,
    prompt = COALESCE(sqlc.narg('prompt'), prompt),
    visibility = COALESCE(sqlc.narg('visibility'), visibility),
    status = COALESCE(sqlc.narg('status'), status),
    updated_at = now()
WHERE id = $1 AND workspace_id = $2
RETURNING *;

-- name: DeleteQuickAction :exec
-- workspace_id is a SQL-layer tenant guard, matching DeleteComment.
DELETE FROM quick_action WHERE id = $1 AND workspace_id = $2;

-- name: DeletePrivateQuickActionsByCreator :exec
-- Run when a member leaves or is removed. A private action is visible and
-- runnable ONLY by its creator, so once they are gone nobody can see it, run
-- it, or clean it up — while it still counts against the workspace's active
-- limit. Public actions are workspace furniture and deliberately survive their
-- author's departure.
DELETE FROM quick_action
WHERE workspace_id = $1 AND created_by_id = $2 AND visibility = 'private';

-- name: TouchQuickActionUsage :exec
-- Best-effort usage telemetry, written after a successful run. Deliberately
-- not part of the run transaction: a failed counter bump must never lose the
-- run the user asked for. It also drives the list order, so it is the one
-- place ordering state changes.
UPDATE quick_action
SET use_count = use_count + 1, last_used_at = now()
WHERE id = $1 AND workspace_id = $2;
