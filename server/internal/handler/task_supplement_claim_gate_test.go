package handler

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func claimSupplement(t *testing.T, req *http.Request) map[string]any {
	t.Helper()
	var got map[string]any
	testutil.Call(t, testHandler.ClaimTaskSupplement, req).Want(http.StatusOK).JSON(&got)
	return got
}

func ownerClaimRequest(taskID string, body any) *http.Request {
	return withURLParam(newOwnerDaemonRequest(http.MethodPost, "/claim", body), "taskId", taskID)
}

func insertUnsignalledSupplement(t *testing.T, f supplementFixture, content string) string {
	t.Helper()
	commentID := dbfx.Comment(t, f.issueID, content)
	dbfx.Exec(t, `
		INSERT INTO task_supplement (task_id, workspace_id, issue_id, comment_id, author_id, client_request_id, status)
		VALUES ($1, $2, $3, $4, $5, $6, 'pending')
	`, f.taskID, testWorkspaceID, f.issueID, commentID, testUserID, uuid.NewString())
	return commentID
}

func TestTaskSupplementClaimRechecksTheCaller(t *testing.T) {
	f := newSupplementFixture(t, "codex", "running", true)
	if got := claimSupplement(t, ownerClaimRequest(f.taskID, map[string]any{})); len(got) != 0 {
		t.Fatalf("owner claim = %+v", got)
	}

	otherDaemon := withURLParam(newDaemonTokenRequest(http.MethodPost, "/claim", map[string]any{}, testWorkspaceID, "another-daemon"), "taskId", f.taskID)
	testutil.Call(t, testHandler.ClaimTaskSupplement, otherDaemon).Want(http.StatusNotFound)

	stranger := ownerClaimRequest(f.taskID, map[string]any{})
	stranger.Header.Set("X-User-ID", uuid.NewString())
	testutil.Call(t, testHandler.ClaimTaskSupplement, stranger).Want(http.StatusNotFound)

	hidden := insertUnsignalledSupplement(t, f, "visible only to the database path")
	taskToken := withURLParam(agentRequest(http.MethodPost, "/claim", map[string]any{}, f.agentID, f.taskID), "taskId", f.taskID)
	if got := claimSupplement(t, taskToken); got["comment_id"] != hidden {
		t.Fatalf("task-token claim = %+v, want the database path's comment %s", got, hidden)
	}
}

func TestTaskSupplementClaimKeepsTheAuthorFilter(t *testing.T) {
	f := newAgentSteerFixture(t)
	created := postAgentComment(t, f.issueID, f.callerAgent, f.callerTask, map[string]any{
		"content": agentMention("Target", f.agentID) + " only fix web", "steer": true,
	})
	if !steeredAgent(created, f.agentID) {
		t.Fatalf("not steered: %+v", created.TriggerOutcomes)
	}
	for range 2 {
		if got := claimSupplement(t, ownerClaimRequest(f.taskID, map[string]any{})); len(got) != 0 {
			t.Fatalf("old-daemon claim = %+v, want nothing", got)
		}
	}
	got := claimSupplement(t, ownerClaimRequest(f.taskID, map[string]any{
		"capabilities": []string{protocol.DaemonCapabilityTaskSupplementAuthorV1},
	}))
	if got["comment_id"] != created.ID || got["author_type"] != "agent" {
		t.Fatalf("author-aware claim = %+v, want comment %s", got, created.ID)
	}
}

func TestTaskSupplementClaimChatGuidance(t *testing.T) {
	sessionID, taskID, _ := newChatSupplementFixture(t, true)
	if got := claimSupplement(t, ownerClaimRequest(taskID, nil)); len(got) != 0 {
		t.Fatalf("empty chat claim = %+v", got)
	}
	sent := sendChatGuidance(t, sessionID, map[string]any{"steer": true, "content": "switch to the new branch"})
	if !sent.Steered {
		t.Fatalf("guidance was not steered: %+v", sent)
	}
	got := claimSupplement(t, ownerClaimRequest(taskID, nil))
	if got["comment_id"] != sent.MessageID || got["content"] != "switch to the new branch" {
		t.Fatalf("chat claim = %+v, want message %s", got, sent.MessageID)
	}
}

// A run with neither an issue nor a chat session keeps the full resolver's
// answer.
func TestTaskSupplementClaimWithoutSourceUsesTheFullResolver(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	runtimeID := dbfx.Runtime(t, "supplement-sourceless", testutil.Cols{"provider": "codex"})
	agentID := dbfx.Agent(t, "Supplement sourceless", runtimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID, "issue_id": nil, "status": "running", "started_at": testutil.Raw("now()")})
	testutil.Call(t, testHandler.ClaimTaskSupplement, ownerClaimRequest(taskID, map[string]any{})).Want(http.StatusNotFound)
	testutil.Call(t, testHandler.ClaimTaskSupplement, ownerClaimRequest(uuid.NewString(), map[string]any{})).Want(http.StatusNotFound)
	testutil.Call(t, testHandler.ClaimTaskSupplement, ownerClaimRequest("not-a-uuid", map[string]any{})).Want(http.StatusBadRequest)
}
