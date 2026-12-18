package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var testSeq atomic.Int64

func createTestUserAndMember(t *testing.T, role string) string {
	t.Helper()
	id := dbfx.User(t, "Fixture user", fmt.Sprintf("fixture-%s@example.test", uuid.NewString()))
	if role != "" {
		dbfx.Member(t, testWorkspaceID, id, role)
	}
	return id
}

type rollbackOnCommitTx struct {
	pgx.Tx
}

func (tx rollbackOnCommitTx) Commit(ctx context.Context) error {
	_ = tx.Tx.Rollback(ctx)
	return errors.New("forced commit failure")
}

type rollbackOnCommitTxStarter struct {
	pool *pgxpool.Pool
}

func (s rollbackOnCommitTxStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return rollbackOnCommitTx{Tx: tx}, nil
}
func (h *Handler) revokeFixtureMembership(w http.ResponseWriter, r *http.Request) {
	m, ok := h.workspaceMember(w, r, workspaceIDFromURL(r, "id"))
	if !ok {
		return
	}
	if err := h.RevokeMembership(r.Context(), m.WorkspaceID, m.UserID, m.ID); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
