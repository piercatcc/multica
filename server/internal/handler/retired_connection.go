package handler

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// Do not discard an outstanding remote session journal during workspace deletion.
func (h *Handler) prepareQoderWorkspaceDeletion(ctx context.Context, ws string) error {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,19))`, ws); err != nil {
		return err
	}
	var busy, pending bool
	err = tx.QueryRow(ctx, `UPDATE cloud_agent_connection SET enabled=false,status='stopped' WHERE provider='qoder_cloud' AND workspace_id=$1 RETURNING COALESCE(busy_until>now(),false),journal_encrypted<>''`, ws).Scan(&busy, &pending)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	if busy || pending {
		return fmt.Errorf("remote step still active")
	}
	return nil
}
