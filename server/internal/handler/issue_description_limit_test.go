package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/fieldlimit"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/textedit"
)

const descMax = fieldlimit.IssueDescriptionMaxChars

func wantDescriptionTooLong(t *testing.T, resp *testutil.Response, actual int) {
	t.Helper()
	body := resp.Want(http.StatusRequestEntityTooLarge).Map()
	if body["code"] != "field_too_long" || body["field"] != "description" || body["max_chars"] != float64(descMax) {
		t.Fatalf("too-long response = %v", body)
	}
	if actual > 0 && body["actual_chars"] != float64(actual) {
		t.Fatalf("actual_chars = %v, want %d", body["actual_chars"], actual)
	}
}

func TestCreateIssueDescriptionLimit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	create := func(description string) *testutil.Response {
		return testutil.Call(t, testHandler.CreateIssue, newRequest("POST", "/api/issues?workspace_id="+testWorkspaceID, map[string]any{
			"title": "description limit", "description": description,
		}))
	}
	// Counted in characters: CJK text at the limit is 192 KiB and still fits.
	var created IssueResponse
	create(strings.Repeat("界", descMax)).Want(http.StatusCreated).JSON(&created)
	t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM issue WHERE id = $1`, created.ID) })
	wantDescriptionTooLong(t, create(strings.Repeat("界", descMax+1)), descMax+1)
}

func TestUpdateIssueDescriptionLimit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	id := dbfx.Issue(t, "description limit", testutil.Cols{"description": "Short"})
	wantDescriptionTooLong(t, putIssueForTest(t, id, map[string]any{"description": strings.Repeat("x", descMax+1)}), descMax+1)
	// Together with other fields it is one transaction: nothing lands.
	wantDescriptionTooLong(t, putIssueForTest(t, id, map[string]any{"description": strings.Repeat("x", descMax+1), "priority": "high"}), descMax+1)
	if got := getIssueForTest(t, id); *got.Description != "Short" || got.Priority == "high" {
		t.Fatalf("a refused write must change nothing: %+v", got)
	}
	putIssueForTest(t, id, map[string]any{"description": strings.Repeat("x", descMax)}).Want(http.StatusOK)

	batch := func(description string) *testutil.Response {
		return testutil.Call(t, testHandler.BatchUpdateIssues, newRequest("PATCH", "/api/issues/batch?workspace_id="+testWorkspaceID, map[string]any{
			"issue_ids": []string{id}, "updates": map[string]any{"description": description},
		}))
	}
	wantDescriptionTooLong(t, batch(strings.Repeat("y", descMax+1)), descMax+1)
}

// A description stored before the limit existed stays editable: other fields
// change freely, and the description can be cut down but not grown.
func TestOversizedDescriptionFromBeforeTheLimit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	stored := "MARK" + strings.Repeat("a", descMax+96)
	id := dbfx.Issue(t, "oversized", testutil.Cols{"description": stored})

	putIssueForTest(t, id, map[string]any{"priority": "high"}).Want(http.StatusOK)
	wantDescriptionTooLong(t, putIssueForTest(t, id, map[string]any{"description": stored + "b"}), descMax+101)
	putIssueForTest(t, id, map[string]any{"description": "MARK" + strings.Repeat("a", descMax+46)}).Want(http.StatusOK)

	edit := func(edits ...textedit.TextEdit) *testutil.Response {
		return testutil.Call(t, testHandler.EditIssueDescription, withURLParam(newRequest("POST", "/api/issues/"+id+"/description/edits", map[string]any{"edits": edits}), "id", id))
	}
	wantDescriptionTooLong(t, edit(textedit.TextEdit{OldText: "MARK", NewText: "MARKX"}), descMax+51)
	edit(textedit.TextEdit{OldText: "MARK", NewText: "M"}).Want(http.StatusOK)

}

func TestEditIssueDescriptionLimit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	id := dbfx.Issue(t, "edit limit", testutil.Cols{"description": "Status: draft"})
	edit := func(edits ...textedit.TextEdit) *testutil.Response {
		return testutil.Call(t, testHandler.EditIssueDescription, withURLParam(newRequest("POST", "/api/issues/"+id+"/description/edits", map[string]any{"edits": edits}), "id", id))
	}
	grown := "Status: " + strings.Repeat("界", descMax)
	wantDescriptionTooLong(t, edit(textedit.TextEdit{OldText: "Status: draft", NewText: grown}), descMax+8)
	// A replace_all that would build a huge string is refused before it does.
	wantDescriptionTooLong(t, edit(textedit.TextEdit{OldText: "a", NewText: strings.Repeat("x", 1<<20), ReplaceAll: true}), 0)

	if got := getIssueForTest(t, id); *got.Description != "Status: draft" {
		t.Fatalf("a refused edit must change nothing: %q", *got.Description)
	}
}

func TestAutopilotPromptLimit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	over := strings.Repeat("p", fieldlimit.AutopilotPromptMaxChars+1)
	create := newRequest("POST", "/api/autopilots?workspace_id="+testWorkspaceID, map[string]any{
		"title": "long prompt", "assignee_id": uuid.New().String(), "execution_mode": "create_issue", "description": over,
	})
	wantDescriptionTooLong(t, testutil.Call(t, testHandler.CreateAutopilot, create), fieldlimit.AutopilotPromptMaxChars+1)

	// A prompt saved before the limit stays editable: other fields change
	// freely, and the prompt can be cut down but not grown.
	runtimeID := createCascadeFixtureRuntime(t, ctx, "Autopilot Prompt Limit Runtime")
	agentID := createCascadeFixtureAgent(t, ctx, runtimeID, "Autopilot Prompt Limit Agent")
	var autopilotID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO autopilot (workspace_id, title, description, assignee_type, assignee_id, status, execution_mode, created_by_type, created_by_id)
		VALUES ($1, 'stored long prompt', $2, 'agent', $3, 'paused', 'create_issue', 'member', $4)
		RETURNING id
	`, testWorkspaceID, strings.Repeat("p", fieldlimit.AutopilotPromptMaxChars+10), agentID, testUserID).Scan(&autopilotID); err != nil {
		t.Fatalf("insert autopilot: %v", err)
	}
	t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM autopilot WHERE id = $1`, autopilotID) })
	update := func(body map[string]any) *testutil.Response {
		req := withURLParam(newRequest("PATCH", "/api/autopilots/"+autopilotID+"?workspace_id="+testWorkspaceID, body), "id", autopilotID)
		return testutil.Call(t, testHandler.UpdateAutopilot, req)
	}
	update(map[string]any{"title": "renamed"}).Want(http.StatusOK)
	wantDescriptionTooLong(t, update(map[string]any{"description": strings.Repeat("p", fieldlimit.AutopilotPromptMaxChars+11)}), fieldlimit.AutopilotPromptMaxChars+11)
	update(map[string]any{"description": strings.Repeat("p", fieldlimit.AutopilotPromptMaxChars+5)}).Want(http.StatusOK)
}
