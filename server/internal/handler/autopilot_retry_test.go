package handler

import (
	"context"
	"github.com/multica-ai/multica/server/internal/testutil"
	"net/http"
	"testing"
)

func TestAutopilotRetryAcrossMemberAndAgent(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	agentID := createWebhookTestAgent(t, "Retry Agent")
	autopilotID := createWebhookTestAutopilot(t, agentID, "active", "run_only")
	dbfx.Cleanup(t, `DELETE FROM agent_task_queue WHERE autopilot_run_id IN (SELECT id FROM autopilot_run WHERE autopilot_id = $1)`, autopilotID)
	dbfx.Cleanup(t, `DELETE FROM autopilot_run WHERE autopilot_id = $1`, autopilotID)
	taskID := callerTask(t, agentID, testUserID)

	asMember := func(key string) AutopilotRunResponse {
		t.Helper()
		r := newRequest("POST", "/api/autopilots/"+autopilotID+"/trigger", nil)
		r.Header.Set("Idempotency-Key", key)
		r = withURLParam(r, "id", autopilotID)
		var run AutopilotRunResponse
		testutil.Call(t, testHandler.TriggerAutopilot, r).Want(http.StatusOK).JSON(&run)
		return run
	}
	asAgent := func(key string) AutopilotRunResponse {
		t.Helper()
		r := newRequest("POST", "/api/autopilots/"+autopilotID+"/trigger?workspace_id="+testWorkspaceID, nil)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Actor-Source", "task_token")
		r.Header.Set("X-Agent-ID", agentID)
		r.Header.Set("X-Task-ID", taskID)
		r = withURLParam(r, "id", autopilotID)
		var run AutopilotRunResponse
		testutil.Call(t, testHandler.TriggerAutopilot, r).Want(http.StatusOK).JSON(&run)
		return run
	}
	tasksFor := func(runID string) int {
		t.Helper()
		var n int
		if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM agent_task_queue WHERE autopilot_run_id = $1`, runID).Scan(&n); err != nil {
			t.Fatalf("count tasks: %v", err)
		}
		return n
	}

	agentRun := asAgent("agentRun-first")
	if retried := asMember("agentRun-first"); retried.ID != agentRun.ID {
		t.Fatalf("member retry of an agent request = run %s, want the original run %s", retried.ID, agentRun.ID)
	}
	if n := tasksFor(agentRun.ID); n != 1 {
		t.Fatalf("agent request has %d tasks after a member retry, want 1", n)
	}

	memberRun := asMember("memberRun-first")
	if retried := asAgent("memberRun-first"); retried.ID != memberRun.ID {
		t.Fatalf("agent retry of a member request = run %s, want the original run %s", retried.ID, memberRun.ID)
	}
	if n := tasksFor(memberRun.ID); n != 1 {
		t.Fatalf("member request has %d tasks after an agent retry, want 1", n)
	}

	var runs int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM autopilot_run WHERE autopilot_id = $1`, autopilotID).Scan(&runs); err != nil {
		t.Fatalf("count runs: %v", err)
	}
	if runs != 2 {
		t.Fatalf("autopilot has %d runs, want 2", runs)
	}
}
