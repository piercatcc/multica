package main

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	dbfx "github.com/multica-ai/multica/server/internal/testutil"
)

func TestProjectJoinRouteRemoved(t *testing.T) {
	if testPool == nil {
		t.Skip("no database connection")
	}
	f := dbfx.New(testPool, testWorkspaceID, testUserID)
	f.WorkspaceID = f.Workspace(t, "Private project recovery", "private-recovery-"+uuid.NewString())
	f.Member(t, f.WorkspaceID, f.UserID, "owner")
	insider := f.User(t, "Private project insider", uuid.NewString()+"@example.test")
	f.Member(t, f.WorkspaceID, insider, "member")
	projectID := f.Project(t, "Recovery target", dbfx.Cols{"visibility": "private"})
	f.InsertNoID(t, "project_member", dbfx.Cols{
		"workspace_id": f.WorkspaceID, "project_id": projectID, "user_id": insider,
	}, "project_id = $1", projectID)
	f.Cleanup(t, `DELETE FROM inbox_item WHERE workspace_id = $1`, f.WorkspaceID)

	runtimeID := f.Runtime(t, "Private project recovery")
	agentID := f.Agent(t, "Private project recovery", runtimeID)
	taskID := f.Task(t, agentID, dbfx.Cols{"runtime_id": runtimeID})
	task := "mat_" + uuid.NewString()
	f.InsertNoID(t, "task_token", dbfx.Cols{
		"token_hash": auth.HashToken(task), "task_id": taskID, "agent_id": agentID,
		"workspace_id": f.WorkspaceID, "user_id": f.UserID,
		"expires_at": dbfx.Raw("now() + interval '1 hour'"),
	}, "token_hash = $1", auth.HashToken(task))

	pat, err := auth.GeneratePATToken()
	if err != nil {
		t.Fatal(err)
	}
	f.Insert(t, "personal_access_token", dbfx.Cols{
		"user_id": f.UserID, "name": "private project recovery", "token_hash": auth.HashToken(pat), "token_prefix": pat[:12],
	})

	router, _ := NewRouterWithOptions(testPool, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil, RouterOptions{})

	call := func(t *testing.T, method, path, token string) *dbfx.Response {
		t.Helper()
		req := dbfx.JSONRequest(method, path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Workspace-ID", f.WorkspaceID)
		// Auth must discard this client assertion and stamp its own.
		req.Header.Set("X-Actor-Source", "member")
		return dbfx.Call(t, router.ServeHTTP, req)
	}
	ownerIsMember := func() bool {
		return f.Count(t, `SELECT count(*) FROM project_member WHERE project_id = $1 AND user_id = $2`, projectID, f.UserID) == 1
	}
	for _, credential := range []string{task, testToken, pat} {
		call(t, http.MethodPost, "/api/projects/"+projectID+"/join", credential).Want(http.StatusNotFound)
		if ownerIsMember() {
			t.Fatal("workspace owner joined private project")
		}
	}
}
