package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type appsFixture struct {
	h *Handler

	agentID string
	issueID string
	taskID  string
	member  string
}

func newAppsFixture(t *testing.T, opts ...func(*connectedapps.Config)) *appsFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	h := *testHandler
	h.cfg.AppURL = "https://multica.ai"
	cfg := connectedapps.Config{
		Queries:       h.Queries,
		TxStarter:     testPool,
		TokenSecret:   connectedapps.DeriveTokenSecret([]byte("apps-test-secret")),
		PublicBaseURL: "https://api.multica.test",
	}
	for _, opt := range opts {
		opt(&cfg)
	}
	apps, err := connectedapps.New(cfg)
	if err != nil {
		t.Fatalf("connectedapps.New: %v", err)
	}
	apps.SetResumer(&h)
	h.ConnectedApps = apps
	withConnectedAppsFlag(t, &h, true)

	// Created before the agent so its cleanup runs after the agent's: tests
	// hand the agent to this member, and agent.owner_id would block the delete.
	member := createTestUserAndMember(t, "member")
	agentID := createHandlerTestAgent(t, fmt.Sprintf("apps-agent-%d", testSeq.Add(1)), nil)
	issueID := createTestIssue(t, "apps confirmation test", "todo", "medium")
	t.Cleanup(func() { deleteTestIssue(t, issueID) })
	taskID := createHandlerTestTaskForAgentOnIssue(t, agentID, issueID)
	if _, err := testPool.Exec(context.Background(), `UPDATE agent_task_queue SET originator_user_id = $1, accountable_user_id = $1, originator_source = 'direct_human' WHERE id = $2`, testUserID, taskID); err != nil {
		t.Fatalf("set originator: %v", err)
	}

	t.Cleanup(func() {
		ctx := context.Background()
		for _, table := range []string{"app_tool_call", "app_action_request", "app_action_rule", "agent_app", "workspace_app_setting", "app_tool_class_override"} {
			testPool.Exec(ctx, `DELETE FROM `+table+` WHERE workspace_id = $1`, testWorkspaceID)
		}
		testPool.Exec(ctx, `DELETE FROM inbox_item WHERE workspace_id = $1 AND type LIKE 'app\_%'`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE agent_id = $1`, agentID)
	})

	return &appsFixture{
		h: &h, agentID: agentID, issueID: issueID, taskID: taskID,
		member: member,
	}
}

func appsReqAs(t *testing.T, userID, method, path string, body any) *http.Request {
	t.Helper()
	req := newRequestAs(userID, method, path, body)
	member, err := testHandler.Queries.GetMemberByUserAndWorkspace(context.Background(), db.GetMemberByUserAndWorkspaceParams{
		UserID: util.MustParseUUID(userID), WorkspaceID: util.MustParseUUID(testWorkspaceID),
	})
	if err != nil {
		t.Fatalf("load member %s: %v", userID, err)
	}
	return req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, member))
}

func (f *appsFixture) putAgentApps(t *testing.T, userID string, apps []map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	req := appsReqAs(t, userID, http.MethodPut, "/api/agents/"+f.agentID+"/apps", map[string]any{"apps": apps})
	f.h.UpdateAgentApps(w, withURLParam(req, "id", f.agentID))
	return w
}

// gateway sends one tools/call to the MCP gateway with the run's token.
func (f *appsFixture) gateway(t *testing.T, token, tool string, args map[string]any) (int, string, bool) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": tool, "arguments": args},
	})
	req := httptest.NewRequest(http.MethodPost, connectedapps.GatewayPath, bytes.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	f.h.AppsGateway(w, req)
	if w.Code != http.StatusOK {
		return w.Code, w.Body.String(), false
	}
	var resp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || len(resp.Result.Content) == 0 {
		t.Fatalf("decode gateway response %s: %v", w.Body.String(), err)
	}
	return w.Code, resp.Result.Content[0].Text, resp.Result.IsError
}

func (f *appsFixture) token(t *testing.T) string {
	t.Helper()
	token, err := connectedapps.SignTaskToken(connectedapps.DeriveTokenSecret([]byte("apps-test-secret")), f.taskID, time.Now().Add(time.Hour))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return token
}

func (f *appsFixture) listRequests(t *testing.T, userID string) []AppRequestResponse {
	t.Helper()
	w := httptest.NewRecorder()
	f.h.ListAppRequests(w, appsReqAs(t, userID, http.MethodGet, "/api/app-requests?issue_id="+f.issueID, nil))
	if w.Code != http.StatusOK {
		t.Fatalf("ListAppRequests: %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		Requests []AppRequestResponse `json:"requests"`
	}
	json.Unmarshal(w.Body.Bytes(), &resp)
	return resp.Requests
}

// legacyRequest seeds an action submitted before per-call approval was removed.
// Existing requests retain their approver, isolation, expiry, and execution checks.
func (f *appsFixture) legacyRequest(t *testing.T, scope, slug, tool, class string, args map[string]any, summary string) AppRequestResponse {
	t.Helper()
	raw, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	req, err := f.h.Queries.CreateAppActionRequest(context.Background(), db.CreateAppActionRequestParams{
		WorkspaceID: parseUUID(testWorkspaceID), Kind: connectedapps.KindAction,
		TaskID: parseUUID(f.taskID), AgentID: parseUUID(f.agentID), IssueID: parseUUID(f.issueID),
		ApproverUserID: parseUUID(testUserID), AccountScope: scope, ToolkitSlug: slug,
		ToolSlug: tool, ActionClass: class, Arguments: raw, Summary: summary,
		ExpiresAt: pgtype.Timestamptz{Time: time.Now().Add(connectedapps.RequestTTL), Valid: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	return f.h.requestResponse(req, parseUUID(testUserID), true)
}

func TestConnectedApps_RejectsTeamGrants(t *testing.T) {
	f := newAppsFixture(t)
	for _, actor := range []string{testUserID, f.member} {
		w := f.putAgentApps(t, actor, []map[string]string{{"toolkit_slug": "gmail", "account_scope": "team", "level": "write"}})
		if w.Code != http.StatusBadRequest && w.Code != http.StatusForbidden {
			t.Fatalf("team grant returned %d", w.Code)
		}
	}
}
func (f *appsFixture) approve(t *testing.T, requestID string, args map[string]any) AppRequestResponse {
	t.Helper()
	var body any
	if args != nil {
		body = map[string]any{"arguments": args}
	}
	req := appsReqAs(t, testUserID, http.MethodPost, "/api/app-requests/"+requestID+"/approve", body)
	var out AppRequestResponse
	testutil.Call(t, f.h.ApproveAppRequest, withURLParam(req, "id", requestID)).Want(http.StatusOK).JSON(&out)
	return out
}

func (f *appsFixture) inboxCount(t *testing.T, recipient, notifType string) int {
	t.Helper()
	var n int
	testPool.QueryRow(context.Background(), `SELECT count(*) FROM inbox_item WHERE workspace_id = $1 AND recipient_id = $2 AND type = $3`, testWorkspaceID, recipient, notifType).Scan(&n)
	return n
}
