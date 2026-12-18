package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

const leakedMcpConfig = `{"mcpServers":{"x":{"env":{"API_KEY":"sk-secret"}}}}`

// A plain member who owns a runtime may delete it, but the refusal must not
// hand them the full config of a teammate's private agent bound to it.
func TestDeleteAgentRuntime_ConflictRedactsOtherMembersAgents(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	memberID := addSecondWorkspaceMember(t, "runtime-conflict-redact@multica.test")

	runtimeID := createCascadeFixtureRuntime(t, ctx, "Conflict Redact Runtime")
	if _, err := testPool.Exec(ctx, `UPDATE agent_runtime SET owner_id = $2 WHERE id = $1`, runtimeID, memberID); err != nil {
		t.Fatalf("hand runtime to member: %v", err)
	}
	agentID := createCascadeFixtureAgent(t, ctx, runtimeID, "Conflict Redact Agent")
	if _, err := testPool.Exec(ctx, `UPDATE agent SET mcp_config = $2 WHERE id = $1`, agentID, leakedMcpConfig); err != nil {
		t.Fatalf("set mcp_config: %v", err)
	}

	w := httptest.NewRecorder()
	req := withURLParam(newRequestAs(memberID, "DELETE", "/api/runtimes/"+runtimeID, nil), "runtimeId", runtimeID)
	testHandler.DeleteAgentRuntime(w, req)
	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
	}
	var body struct {
		ActiveAgents []AgentResponse `json:"active_agents"`
	}
	if err := json.NewDecoder(w.Body).Decode(&body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(body.ActiveAgents) != 1 || body.ActiveAgents[0].ID != agentID {
		t.Fatalf("expected one active agent %s, got %+v", agentID, body.ActiveAgents)
	}
	if got := body.ActiveAgents[0]; len(got.McpConfig) != 0 && string(got.McpConfig) != "null" {
		t.Fatalf("409 body mcp_config = %s, want it redacted", got.McpConfig)
	}
}

func addSecondWorkspaceMember(t *testing.T, email string) string {
	t.Helper()
	ctx := context.Background()

	var userID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO "user" (name, email) VALUES ('Second Member', $1) RETURNING id
	`, email).Scan(&userID); err != nil {
		t.Fatalf("create second member: %v", err)
	}
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM chat_session WHERE creator_id = $1`, userID)
		testPool.Exec(context.Background(), `DELETE FROM "user" WHERE id = $1`, userID)
	})

	if _, err := testPool.Exec(ctx, `
		INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, 'member')
	`, testWorkspaceID, userID); err != nil {
		t.Fatalf("add second member: %v", err)
	}
	return userID
}
