package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// Database errors must not reach the manual trigger response.
func TestTriggerAutopilot_InternalFailureDoesNotEchoError(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}

	agentID := createWebhookTestAgent(t, "MUL-6472 Trigger Agent")
	autopilotID := createWebhookTestAutopilot(t, agentID, "active", "run_only")

	// PostgreSQL text cannot represent NUL. Inject it directly into this
	// test request to fail the idempotency lookup without changing the schema.
	const idempotencyKey = "invalid\x00key"
	req := testutil.WithHeaders(
		newRequest("POST", "/api/autopilots/"+autopilotID+"/trigger", nil),
		"Idempotency-Key", idempotencyKey,
		"X-Actor-Source", "task_token",
		"X-Agent-ID", agentID,
		"X-Task-ID", callerTask(t, agentID, testUserID),
	)
	res := testutil.Call(t, testHandler.TriggerAutopilot, withURLParam(req, "id", autopilotID)).
		Want(http.StatusInternalServerError)

	if got := res.Map()["error"]; got != "failed to trigger autopilot" {
		t.Fatalf("error = %#v, want the fixed string with no error chain appended", got)
	}
	// Substrings of the chain this failure actually produces, plus the pgx
	// marker every DB-level failure on this path would carry.
	for _, leak := range []string{"create run", "idempotent", "invalid byte", "encoding", "sqlstate"} {
		if strings.Contains(strings.ToLower(res.Text()), leak) {
			t.Fatalf("500 body leaks internal detail %q: %s", leak, res.Text())
		}
	}
}
