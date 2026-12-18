package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// privacyBeginHook changes committed state after the HTTP preflight but before
// the mutation transaction. No sleeps or scheduling assumptions are needed to
// reproduce a stale authorization decision.
type privacyBeginHook func(context.Context) (pgx.Tx, error)

func (hook privacyBeginHook) Begin(ctx context.Context) (pgx.Tx, error) { return hook(ctx) }

func TestAgentBindingRechecksRuntimeVisibilityInTransaction(t *testing.T) {
	if testHandler == nil {
		t.Fatal("database-backed handler fixture is required")
	}
	for _, create := range []bool{true, false} {
		t.Run(map[bool]string{true: "create", false: "rebind"}[create], func(t *testing.T) {
			runtimeID, _, memberID := runtimeVisibilityFixture(t)
			dbfx.Exec(t, `UPDATE agent_runtime SET visibility = 'public' WHERE id = $1`, runtimeID)
			h := *testHandler
			h.TxStarter = privacyBeginHook(func(ctx context.Context) (pgx.Tx, error) {
				dbfx.Exec(t, `UPDATE agent_runtime SET visibility = 'private' WHERE id = $1`, runtimeID)
				return testPool.Begin(ctx)
			})
			body := map[string]any{"name": "Delayed Runtime Binding", "runtime_id": runtimeID}
			method, path, param, id, handler := http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/agents", "workspaceId", testWorkspaceID, h.CreateAgent
			if !create {
				id = createRuntimePrivacyAgent(t, runtimeID, memberID, "Delayed Runtime Rebind")
				dbfx.Exec(t, `UPDATE agent SET runtime_id = NULL WHERE id = $1`, id)
				method, path, param, handler = http.MethodPatch, "/api/agents/"+id, "id", h.UpdateAgent
			}
			req := newRequestAs(memberID, method, path, body)
			testutil.Call(t, handler, testutil.WithURLParams(req, param, id)).Want(http.StatusForbidden)
			var count int
			if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM agent WHERE runtime_id = $1 AND owner_id = $2`, runtimeID, memberID).Scan(&count); err != nil || count != 0 {
				t.Fatalf("delayed binding persisted: count=%d err=%v", count, err)
			}
		})
	}
}

func createRuntimePrivacyAgent(t *testing.T, runtimeID, ownerID, name string) string {
	t.Helper()
	return dbfx.Agent(t, name, runtimeID, testutil.Cols{
		"owner_id": ownerID,
	})
}

func mustTestUUID(t *testing.T, raw string) pgtype.UUID {
	t.Helper()
	value, err := uuidFromString(raw)
	if err != nil {
		t.Fatalf("parse test UUID %q: %v", raw, err)
	}
	return value
}
