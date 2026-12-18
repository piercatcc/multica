package handler

import (
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func personalAccountFixture(t *testing.T) pgtype.UUID {
	t.Helper()
	return parseUUID(dbfx.User(t, "Personal", uuid.NewString()+"@example.test"))
}

func TestEnsurePersonalWorkspaceReusesOwnedData(t *testing.T) {
	user := personalAccountFixture(t)
	other := personalAccountFixture(t)
	seed := func(role string) string {
		id := dbfx.Workspace(t, "Existing", "owned-"+uuid.NewString())
		dbfx.Member(t, id, uuidToString(user), role)
		return id
	}
	shared := seed("admin")
	dbfx.Member(t, shared, uuidToString(other), "owner")
	pending := seed("owner")
	dbfx.Exec(t, `UPDATE workspace SET deletion_pending_at=now(), created_at='1999-01-01' WHERE id=$1`, pending)
	first := seed("owner")
	second := seed("owner")
	dbfx.Exec(t, `UPDATE workspace SET created_at='2001-01-01' WHERE id=$1`, first)
	dbfx.Exec(t, `UPDATE member SET pinned_at=now() WHERE workspace_id=$1 AND user_id=$2`, second, user)
	ws, err := testHandler.EnsurePersonalWorkspace(t.Context(), user)
	if err != nil || uuidToString(ws.ID) != first {
		t.Fatalf("expected earliest owner workspace %s, got %s: %v", first, uuidToString(ws.ID), err)
	}
}

func TestEnsurePersonalWorkspaceConcurrentBootstrap(t *testing.T) {
	user := personalAccountFixture(t)
	const count = 6
	var results [count]db.Workspace
	var errs [count]error
	var wg sync.WaitGroup
	for i := range count {
		wg.Add(1)
		go func() { defer wg.Done(); results[i], errs[i] = testHandler.EnsurePersonalWorkspace(t.Context(), user) }()
	}
	wg.Wait()
	seen := map[pgtype.UUID]bool{}
	for _, ws := range results {
		if ws.ID.Valid && !seen[ws.ID] {
			seen[ws.ID] = true
			dbfx.Cleanup(t, `DELETE FROM workspace WHERE id=$1`, ws.ID)
			dbfx.Cleanup(t, `DELETE FROM member WHERE workspace_id=$1`, ws.ID)
			dbfx.Cleanup(t, `DELETE FROM issue_status WHERE workspace_id=$1`, ws.ID)
		}
	}
	for i, err := range errs {
		if err != nil {
			t.Fatalf("attempt %d: %v", i, err)
		}
	}
	ws := results[0]
	if len(seen) != 1 || ws.IssuePrefix == "" {
		t.Fatalf("expected one initialized workspace, got %d", len(seen))
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM member WHERE user_id=$1 AND role='owner'`, user); n != 1 {
		t.Fatalf("owner rows = %d", n)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM issue_status WHERE workspace_id=$1`, ws.ID); n != 7 {
		t.Fatalf("built-in statuses = %d", n)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM workspace WHERE id=$1 AND settings->>'agent_git_identity_mode'='bot'`, ws.ID); n != 1 {
		t.Fatal("new workspace missing Git defaults")
	}
	if ws.Slug == "dev" {
		additional := dbfx.Workspace(t, "Older", "older-"+uuid.NewString())
		dbfx.Member(t, additional, uuidToString(user), "owner")
		dbfx.Exec(t, `UPDATE workspace SET created_at='2001-01-01' WHERE id=$1`, additional)
		got, err := testHandler.EnsurePersonalWorkspace(t.Context(), user)
		if err != nil || got.ID != ws.ID {
			t.Fatalf("dev should take priority: %v", err)
		}
	}
}

func TestEnsurePersonalWorkspaceRejectsMissingOrRetiredUser(t *testing.T) {
	user := personalAccountFixture(t)
	dbfx.Exec(t, `UPDATE "user" SET deleted_at=now() WHERE id=$1`, user)
	for _, id := range []pgtype.UUID{{}, user, parseUUID(uuid.NewString())} {
		if _, err := testHandler.EnsurePersonalWorkspace(t.Context(), id); err == nil {
			t.Fatalf("workspace accepted invalid owner %v", id)
		}
	}
}
