package handler

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func (f *appsFixture) overview(t *testing.T, userID string) (AppsOverviewResponse, map[string]json.RawMessage) {
	t.Helper()
	res := testutil.Call(t, f.h.GetAppsOverview, appsReqAs(t, userID, http.MethodGet, "/api/apps", nil)).Want(http.StatusOK)
	var typed AppsOverviewResponse
	var raw map[string]json.RawMessage
	res.JSON(&typed).JSON(&raw)
	return typed, raw
}

func TestConnectedApps_AgentAsksForNewAppRefused(t *testing.T) {
	cases := map[string]struct {
		setup func(f *appsFixture)
		app   string
		want  string
	}{
		"run starter cannot edit the agent": {
			setup: func(f *appsFixture) {
				dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=$1, accountable_user_id=$1 WHERE id=$2`, f.member, f.taskID)
			},
			app: "mobbin", want: "cannot add apps to you",
		},
		"no human originator": {
			setup: func(f *appsFixture) {
				dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=NULL, accountable_user_id=$1 WHERE id=$2`, testUserID, f.taskID)
			},
			app: "mobbin", want: "no person triggered this run",
		},
		"unknown app": {app: "no_such_toolkit", want: "there is no app"},
		"outside the catalog": {
			setup: func(f *appsFixture) {
				dbfx.Exec(t, `INSERT INTO workspace_app_setting (workspace_id, catalog_mode, allowed_toolkits) VALUES ($1, 'custom', '{feishu}')`, testWorkspaceID)
			},
			app: "mobbin", want: "not available in this workspace",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			f := newRemoteAppsFixture(t).appsFixture
			if tc.setup != nil {
				tc.setup(f)
			}
			_, text, isErr := f.gateway(t, f.token(t), "apps_request_connection", map[string]any{"app": tc.app})
			if !isErr || !strings.Contains(text, tc.want) {
				t.Fatalf("response = %s (error %v), want %q", text, isErr, tc.want)
			}
			if n := dbfx.Count(t, `SELECT count(*) FROM app_action_request WHERE task_id=$1`, f.taskID); n != 0 {
				t.Fatalf("refused ask created %d requests", n)
			}
		})
	}
}

// Approving a request that adds an app re-checks that the approver may edit
// the agent, and withdraws the request when they no longer may.
func TestConnectedApps_AddAppApprovalFailsClosed(t *testing.T) {
	f := newRemoteAppsFixture(t).appsFixture
	dbfx.Exec(t, `UPDATE agent SET owner_id=$1 WHERE id=$2`, f.member, f.agentID)
	dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=$1, accountable_user_id=$1 WHERE id=$2`, f.member, f.taskID)
	if _, text, isErr := f.gateway(t, f.token(t), "apps_request_connection", map[string]any{"app": "mobbin"}); isErr {
		t.Fatalf("owner asks: %s", text)
	}
	var requestID string
	dbfx.QueryRow(t, `SELECT id FROM app_action_request WHERE task_id=$1 AND kind='connect'`, f.taskID).Scan(&requestID)

	dbfx.Exec(t, `UPDATE agent SET owner_id=$1 WHERE id=$2`, testUserID, f.agentID)
	req := withURLParam(appsReqAs(t, f.member, http.MethodPost, "/api/app-requests/"+requestID+"/approve", nil), "id", requestID)
	testutil.Call(t, f.h.ApproveAppRequest, req).Want(http.StatusForbidden)
	if got := f.requestStatus(t, requestID); got != "cancelled" {
		t.Fatalf("request after a refused approval = %s, want cancelled", got)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM agent_app WHERE agent_id=$1`, f.agentID); n != 0 {
		t.Fatalf("refused approval attached %d apps", n)
	}
}
