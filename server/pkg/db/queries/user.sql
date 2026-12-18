-- name: GetUser :one
SELECT * FROM "user"
WHERE id = $1;

-- name: GetUserByEmail :one
SELECT * FROM "user"
WHERE email = $1;

-- name: GetUsersByIDs :many
-- Batch lookup from the GLOBAL user table (not gated on membership, so departed
-- members still render). Used to enrich attribution initiator / originator refs on
-- task responses without an N+1 (MUL-4302 §9). Returns display and Git identity fields.
SELECT id, name, email, avatar_url, github_user_id, github_login, git_name, git_email FROM "user"
WHERE id = ANY(@ids::uuid[]);

-- name: CreateUser :one
INSERT INTO "user" (name, email, avatar_url)
VALUES ($1, $2, $3)
RETURNING *;

-- name: UpdateUser :one
-- Patches the user-controlled profile fields. Each parameter follows
-- COALESCE-on-NULL semantics so the handler can omit any field it
-- doesn't intend to write.
--
-- `timezone` (Viewing-tz preference) participates in
-- the same shape but uses sqlc.narg + a sentinel-string convention:
-- the handler passes the empty string "" to mean "clear back to NULL"
-- (browser-detected fallback), an IANA name like "Asia/Shanghai" to
-- pin a value, and `sqlc.narg('timezone') IS NULL` (no value at all)
-- to leave the existing column untouched. Folding it into UpdateUser
-- rather than carrying a dedicated UpdateUserTimezone keeps the
-- profile-patch shape uniform between Preferences fields.
UPDATE "user" SET
    name = COALESCE($2, name),
    avatar_url = COALESCE($3, avatar_url),
    language = COALESCE($4, language),
    profile_description = COALESCE(sqlc.narg('profile_description'), profile_description),
    timezone = CASE
        WHEN sqlc.narg('timezone')::text IS NULL THEN timezone
        WHEN sqlc.narg('timezone')::text = ''    THEN NULL
        ELSE sqlc.narg('timezone')::text
    END,
    git_name = CASE
        WHEN sqlc.narg('git_name')::text IS NULL THEN git_name
        WHEN sqlc.narg('git_name')::text = ''    THEN NULL
        ELSE sqlc.narg('git_name')::text
    END,
    git_email = CASE
        WHEN sqlc.narg('git_email')::text IS NULL THEN git_email
        WHEN sqlc.narg('git_email')::text = ''    THEN NULL
        ELSE sqlc.narg('git_email')::text
    END,
    updated_at = now()
WHERE id = $1
  -- A tombstone takes no personal data, even from a request that was
  -- already in flight when the account was deleted.
  AND deleted_at IS NULL
RETURNING *;

-- name: UpdateUserGitHubIdentity :one
UPDATE "user" SET
    github_user_id = $2,
    github_login = $3,
    updated_at = now()
WHERE id = $1
  AND deleted_at IS NULL
RETURNING *;

-- name: ClearUserGitHubIdentity :one
UPDATE "user" SET
    github_user_id = NULL,
    github_login = NULL,
    updated_at = now()
WHERE id = $1
  AND deleted_at IS NULL
RETURNING *;

-- name: GetUserDeletedAt :one
-- Account state for the auth check: NULL while the account is live.
SELECT deleted_at FROM "user"
WHERE id = $1;

-- name: LockUserForDeletion :one
-- Serializes concurrent deletion requests for one account.
SELECT * FROM "user"
WHERE id = $1
FOR UPDATE;

-- name: TombstoneUser :one
-- Turns a live account into a tombstone: the id stays so authored content
-- keeps a valid author, every personal field is cleared, and the email is
-- replaced so the address can sign up again as a new account.
UPDATE "user" SET
    deleted_at = now(),
    name = '',
    email = 'deleted-' || id::text || '@deleted.invalid',
    avatar_url = NULL,
    profile_description = '',
    onboarding_questionnaire = '{}'::jsonb,
    cloud_waitlist_email = NULL,
    cloud_waitlist_reason = NULL,
    language = NULL,
    timezone = NULL,
    starter_content_state = NULL,
    whats_new_seen_version = NULL,
    github_user_id = NULL,
    github_login = NULL,
    git_name = NULL,
    git_email = NULL,
    updated_at = now()
WHERE id = $1
  AND deleted_at IS NULL
RETURNING *;
