package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestRunProgressSnapshot(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := t.Context()
	runtimeID := handlerTestRuntimeID(t)
	agent := dbfx.Agent(t, "progress agent", runtimeID, testutil.Cols{"owner_id": testUserID})
	id := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "status": "running", "started_at": testutil.Raw("now()-interval '12 minutes'")})
	read := func() *runProgress {
		var rows []AgentTaskResponse
		testutil.Call(t, testHandler.ListWorkspaceAgentTaskSnapshot, newRequest("GET", "/api/agent-task-snapshot", nil)).Want(http.StatusOK).JSON(&rows)
		for _, row := range rows {
			if row.ID == id {
				return row.Progress
			}
		}
		t.Fatal("missing task")
		return nil
	}
	if p := read(); p == nil || p.Event != "started" || p.QuietMinutes < 12 {
		t.Fatalf("initial: %+v", p)
	}
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": id, "seq": 1, "type": "tool_use", "created_at": testutil.Raw("now()-interval '6 minutes'")})
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": id, "seq": 2, "type": "status", "content": "heartbeat"})
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": id, "seq": 3, "type": "text", "content": "  "})
	if p := read(); p == nil || p.Seq != 1 || p.Event != "tool_use" || p.QuietMinutes < 6 {
		t.Fatalf("tool: %+v", p)
	}
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": id, "seq": 4, "type": "tool_result"})
	if p := read(); p == nil || p.Seq != 4 || p.Event != "tool_result" {
		t.Fatalf("resume: %+v", p)
	}
	started := read().At.String()
	tasks := []AgentTaskResponse{{ID: id, Status: "running", Restricted: true, StartedAt: &started}}
	testHandler.hydrateRunProgress(ctx, testWorkspaceID, testUserID, tasks)
	if tasks[0].Progress != nil {
		t.Fatal("restricted progress disclosed")
	}
}

func TestRunProgressPrivateChat(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	owner := dbfx.User(t, "Progress owner", "progress-owner@example.test")
	dbfx.Member(t, testWorkspaceID, owner, "member")
	runtimeID := handlerTestRuntimeID(t)
	agent := dbfx.Agent(t, "progress chatbot", runtimeID, testutil.Cols{"owner_id": owner})
	chat := dbfx.ChatSession(t, agent, testutil.Cols{"creator_id": owner})
	id := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "status": "running", "chat_session_id": chat, "started_at": testutil.Raw("now()")})
	for _, viewer := range []string{owner, testUserID} {
		var rows []AgentTaskResponse
		testutil.Call(t, testHandler.ListWorkspaceAgentTaskSnapshot, newRequestAs(viewer, "GET", "/api/agent-task-snapshot", nil)).Want(http.StatusOK).JSON(&rows)
		found := false
		for _, row := range rows {
			if row.ID != id {
				continue
			}
			found = true
			if (row.Progress != nil) != (viewer == owner) {
				t.Fatalf("unexpected progress visibility for viewer %s", viewer)
			}
		}
		if !found {
			t.Fatal("snapshot omitted chat task")
		}
	}
}
