package handler

import (
	"context"
	"net/http"
	"sort"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func memberTargets(ids ...string) []map[string]any {
	out := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		out = append(out, map[string]any{"target_type": "member", "target_id": id})
	}
	return out
}

func workspaceTarget() []map[string]any {
	return []map[string]any{{"target_type": "workspace", "target_id": testWorkspaceID}}
}

func createAgentWithAccessAs(t *testing.T, userID, runtimeID, name, mode string, targets []map[string]any) *testutil.Response {
	t.Helper()
	body := map[string]any{"name": name, "runtime_id": runtimeID, "permission_mode": mode}
	if targets != nil {
		body["invocation_targets"] = targets
	}
	t.Cleanup(func() {
		ctx := context.Background()
		testPool.Exec(ctx, `DELETE FROM agent_invocation_target WHERE agent_id IN (SELECT id FROM agent WHERE workspace_id = $1 AND name = $2)`, testWorkspaceID, name)
		testPool.Exec(ctx, `DELETE FROM agent WHERE workspace_id = $1 AND name = $2`, testWorkspaceID, name)
	})
	return testutil.Call(t, testHandler.CreateAgent, newRequestAs(userID, http.MethodPost, "/api/agents?workspace_id="+testWorkspaceID, body))
}

func agentCountByName(t *testing.T, name string) int {
	t.Helper()
	var n int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM agent WHERE workspace_id = $1 AND name = $2`, testWorkspaceID, name).Scan(&n); err != nil {
		t.Fatalf("count agents: %v", err)
	}
	return n
}

func updateAgentAccessAs(t *testing.T, userID, agentID, mode string, targets []map[string]any) *testutil.Response {
	t.Helper()
	body := map[string]any{"permission_mode": mode}
	if targets != nil {
		body["invocation_targets"] = targets
	}
	req := withURLParam(newRequestAs(userID, http.MethodPut, "/api/agents/"+agentID, body), "id", agentID)
	return testutil.Call(t, testHandler.UpdateAgent, req)
}

// agentAccess is an agent's stored permission mode and sorted target keys.
func agentAccess(t *testing.T, agentID string) (string, []string) {
	t.Helper()
	ctx := context.Background()
	a, err := testHandler.Queries.GetAgent(ctx, parseUUID(agentID))
	if err != nil {
		t.Fatalf("load agent: %v", err)
	}
	rows, err := testHandler.Queries.ListAgentInvocationTargets(ctx, a.ID)
	if err != nil {
		t.Fatalf("load targets: %v", err)
	}
	keys := make([]string, 0, len(rows))
	for _, row := range rows {
		keys = append(keys, row.TargetType+":"+uuidToString(row.TargetID))
	}
	sort.Strings(keys)
	return a.PermissionMode, keys
}

func memberKeys(ids ...string) []string {
	keys := make([]string, 0, len(ids))
	for _, id := range ids {
		keys = append(keys, "member:"+id)
	}
	sort.Strings(keys)
	return keys
}

func wantAgentAccess(t *testing.T, agentID, wantMode string, wantKeys []string) {
	t.Helper()
	mode, keys := agentAccess(t, agentID)
	if mode != wantMode || len(keys) != len(wantKeys) {
		t.Fatalf("access = %s %v, want %s %v", mode, keys, wantMode, wantKeys)
	}
	for i := range keys {
		if keys[i] != wantKeys[i] {
			t.Fatalf("access = %s %v, want %s %v", mode, keys, wantMode, wantKeys)
		}
	}
}

func TestAgentInvocationMembersAddsClassification(t *testing.T) {
	ws := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	a := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	b := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	team := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	members := func(ids ...pgtype.UUID) resolvedPermission {
		p := resolvedPermission{mode: permissionModePublicTo}
		for _, id := range ids {
			p.targets = append(p.targets, targetSpec{targetType: invocationTargetMember, targetID: id})
		}
		return p
	}
	rows := func(specs ...targetSpec) []db.AgentInvocationTarget {
		out := make([]db.AgentInvocationTarget, 0, len(specs))
		for _, s := range specs {
			out = append(out, db.AgentInvocationTarget{TargetType: s.targetType, TargetID: s.targetID})
		}
		return out
	}
	workspace := targetSpec{targetType: invocationTargetWorkspace, targetID: ws}
	memberA := targetSpec{targetType: invocationTargetMember, targetID: a}
	memberB := targetSpec{targetType: invocationTargetMember, targetID: b}
	for _, tc := range []struct {
		name       string
		beforeMode string
		before     []db.AgentInvocationTarget
		after      resolvedPermission
		want       bool
	}{
		{"create private", permissionModePrivate, nil, resolvedPermission{mode: permissionModePrivate}, false},
		{"create workspace", permissionModePrivate, nil, resolvedPermission{mode: permissionModePublicTo, targets: []targetSpec{workspace}}, false},
		{"create members", permissionModePrivate, nil, members(a), true},
		{"create team", permissionModePrivate, nil, resolvedPermission{mode: permissionModePublicTo, targets: []targetSpec{{targetType: invocationTargetTeam, targetID: team}}}, true},
		{"workspace plus members is workspace", permissionModePrivate, nil, resolvedPermission{mode: permissionModePublicTo, targets: []targetSpec{memberA, workspace}}, false},
		{"same list", permissionModePublicTo, rows(memberA, memberB), members(b, a), false},
		{"remove", permissionModePublicTo, rows(memberA, memberB), members(a), false},
		{"add", permissionModePublicTo, rows(memberA), members(a, b), true},
		{"swap", permissionModePublicTo, rows(memberA), members(b), true},
		{"workspace to members", permissionModePublicTo, rows(workspace), members(a), true},
		{"workspace and member to the same member", permissionModePublicTo, rows(workspace, memberA), members(a), true},
		{"private to members", permissionModePrivate, nil, members(a), true},
		{"members to private", permissionModePublicTo, rows(memberA), resolvedPermission{mode: permissionModePrivate}, false},
		{"members to workspace", permissionModePublicTo, rows(memberA), resolvedPermission{mode: permissionModePublicTo, targets: []targetSpec{workspace}}, false},
	} {
		if got := agentInvocationMembersAdds(tc.beforeMode, tc.before, tc.after); got != tc.want {
			t.Errorf("%s: adds = %v, want %v", tc.name, got, tc.want)
		}
	}
}
