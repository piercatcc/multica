package handler

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// EnsurePersonalWorkspace resolves an owner's existing data before provisioning
// anything. The user row serializes first login across tabs and server processes.
func (h *Handler) EnsurePersonalWorkspace(ctx context.Context, userID pgtype.UUID) (db.Workspace, error) {
	if !userID.Valid {
		return db.Workspace{}, pgx.ErrNoRows
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return db.Workspace{}, err
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	var id pgtype.UUID
	if err = tx.QueryRow(ctx, `SELECT id FROM "user" WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, userID).Scan(&id); err != nil {
		return db.Workspace{}, fmt.Errorf("lock personal account: %w", err)
	}
	err = tx.QueryRow(ctx, `SELECT w.id FROM workspace w JOIN member m ON m.workspace_id=w.id
 WHERE m.user_id=$1 AND m.role='owner' AND w.deletion_pending_at IS NULL
 ORDER BY (w.slug='dev') DESC, w.created_at, w.id LIMIT 1
 FOR SHARE OF w,m`, userID).Scan(&id)
	var ws db.Workspace
	switch {
	case err == nil:
		ws, err = q.GetWorkspace(ctx, id)
	case errors.Is(err, pgx.ErrNoRows):
		// Two different owners can bootstrap concurrently. Serialize only the
		// allocation of the shared default slug, never adopt its current holder.
		if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('multica.personal.workspace.slug', 0))`); err != nil {
			return db.Workspace{}, err
		}
		slug := "dev"
		if _, lookupErr := q.GetWorkspaceBySlug(ctx, slug); lookupErr == nil {
			slug = "dev-" + uuidToString(userID)
		} else if !errors.Is(lookupErr, pgx.ErrNoRows) {
			return db.Workspace{}, lookupErr
		}
		ws, err = initializeOwnedWorkspace(ctx, q, userID, db.CreateWorkspaceParams{Name: "Personal", Slug: slug, IssuePrefix: defaultIssuePrefixFromSlug(slug)})
	}
	if err != nil {
		return db.Workspace{}, fmt.Errorf("resolve personal workspace: %w", err)
	}
	if err = tx.Commit(ctx); err != nil {
		return db.Workspace{}, err
	}
	return ws, nil
}

// All creation paths must commit the owner, Git defaults and issue statuses together.
func initializeOwnedWorkspace(ctx context.Context, q *db.Queries, userID pgtype.UUID, params db.CreateWorkspaceParams) (db.Workspace, error) {
	ws, err := q.CreateWorkspace(ctx, params)
	if err != nil {
		return db.Workspace{}, err
	}
	ws, err = q.UpdateWorkspace(ctx, db.UpdateWorkspaceParams{ID: ws.ID, Settings: []byte(`{"agent_git_identity_mode":"bot"}`)})
	if err != nil {
		return db.Workspace{}, fmt.Errorf("initialize workspace settings: %w", err)
	}
	if _, err = q.CreateMember(ctx, db.CreateMemberParams{WorkspaceID: ws.ID, UserID: userID, Role: "owner"}); err != nil {
		return db.Workspace{}, fmt.Errorf("add workspace owner: %w", err)
	}
	if err = issuestatus.EnsureNewWorkspace(ctx, q, ws.ID); err != nil {
		return db.Workspace{}, fmt.Errorf("seed issue statuses: %w", err)
	}
	return ws, nil
}
