package handler

import (
	"context"
	"fmt"
	"github.com/google/uuid"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func runtimeSharingPatch(t *testing.T, runtimeID, actorID string, body map[string]any) *testutil.Response {
	t.Helper()
	req := newRequestAs(actorID, http.MethodPatch, "/api/runtimes/"+runtimeID, body)
	return testutil.Call(t, testHandler.UpdateAgentRuntime, testutil.WithURLParams(req, "runtimeId", runtimeID))
}

func TestRuntimeSharingAccess(t *testing.T) {
	if testHandler == nil {
		t.Fatal("database-backed fixture required")
	}
	rtID, ownerID, memberID := runtimeVisibilityFixture(t)
	dbfx.Exec(t, "UPDATE agent_runtime SET shared_with=ARRAY[$1::uuid] WHERE id=$2", memberID, rtID)
	var visible []AgentRuntimeResponse
	testutil.Call(t, testHandler.ListAgentRuntimes, newRequestAs(memberID, http.MethodGet, "/api/runtimes", nil)).Want(http.StatusOK).JSON(&visible)
	found := false
	for _, rt := range visible {
		found = found || rt.ID == rtID
	}
	if !found {
		t.Fatal("shared runtime missing from recipient list")
	}
	for _, tc := range []struct {
		actor  string
		status int
	}{{ownerID, 200}, {memberID, 200}, {testUserID, 404}} {
		req := newRequestAs(tc.actor, http.MethodGet, "/api/runtimes/"+rtID+"/usage", nil)
		testutil.Call(t, testHandler.GetRuntimeUsage, testutil.WithURLParams(req, "runtimeId", rtID)).Want(tc.status)
	}
	for _, actor := range []string{memberID, testUserID} {
		runtimeSharingPatch(t, rtID, actor, map[string]any{"shared_with": []string{testUserID}}).Want(http.StatusForbidden)
	}
	t.Cleanup(func() { testPool.Exec(context.Background(), `DELETE FROM agent WHERE runtime_id = $1`, rtID) })
	testutil.Call(t, testHandler.CreateAgent, newRequestAs(memberID, http.MethodPost, "/api/agents", map[string]any{
		"name": "Shared runtime recipient", "runtime_id": rtID,
	})).Want(http.StatusCreated)
	testutil.Call(t, testHandler.CreateAgent, newRequestAs(testUserID, http.MethodPost, "/api/agents", map[string]any{
		"name": "Unselected runtime admin", "runtime_id": rtID,
	})).Want(http.StatusForbidden)
}

func TestRuntimeSharingRejectsInvalidRecipients(t *testing.T) {
	if testHandler == nil {
		t.Fatal("database-backed fixture required")
	}
	rtID, ownerID, _ := runtimeVisibilityFixture(t)
	outsider := dbfx.Insert(t, "user", testutil.Cols{"name": "Outside workspace", "email": "runtime-sharing-outside@multica.test"})
	for _, recipients := range [][]string{{"bad-uuid"}, {outsider}} {
		runtimeSharingPatch(t, rtID, ownerID, map[string]any{"shared_with": recipients, "custom_name": "must not save"}).Want(http.StatusForbidden)
	}
	req := newRequestAs(outsider, http.MethodPatch, "/api/runtimes/"+rtID, map[string]any{"shared_with": []string{outsider}})
	testutil.Call(t, testHandler.UpdateAgentRuntime, testutil.WithURLParams(req, "runtimeId", rtID)).Want(http.StatusNotFound)
	rt, err := testHandler.Queries.GetAgentRuntime(context.Background(), mustTestUUID(t, rtID))
	if err != nil || len(rt.SharedWith) != 0 || rt.CustomName.Valid {
		t.Fatalf("invalid input partially saved: %+v, %v", rt, err)
	}
}

func TestRuntimeSharingMemberRemovalClearsGrant(t *testing.T) {
	rtID, _, memberID := runtimeVisibilityFixture(t)
	dbfx.Exec(t, "UPDATE agent_runtime SET shared_with=ARRAY[$1::uuid] WHERE id=$2", memberID, rtID)
	agentID := createRuntimePrivacyAgent(t, rtID, memberID, "Departing member agent")
	taskID := dbfx.Task(t, agentID, testutil.Cols{"runtime_id": rtID, "status": "running"})

	member, err := testHandler.Queries.GetMemberByUserAndWorkspace(context.Background(), db.GetMemberByUserAndWorkspaceParams{
		WorkspaceID: mustTestUUID(t, testWorkspaceID), UserID: mustTestUUID(t, memberID),
	})
	if err != nil {
		t.Fatal(err)
	}
	req := newRequest(http.MethodDelete, "/api/workspaces/"+testWorkspaceID+"/members/"+uuidToString(member.ID), nil)
	testutil.Call(t, testHandler.revokeFixtureMembership, testutil.WithURLParams(asUser(req, memberID), "id", testWorkspaceID, "memberId", uuidToString(member.ID))).Want(http.StatusNoContent)
	rt, err := testHandler.Queries.GetAgentRuntime(context.Background(), mustTestUUID(t, rtID))
	if err != nil || len(rt.SharedWith) != 0 {
		t.Fatalf("departed member retained grant: %+v %v", rt.SharedWith, err)
	}
	task, err := testHandler.Queries.GetAgentTask(context.Background(), mustTestUUID(t, taskID))
	if err != nil || task.Status != "cancelled" {
		t.Fatalf("departed member's run survived: %+v %v", task, err)
	}
	a, err := testHandler.Queries.GetAgent(context.Background(), mustTestUUID(t, agentID))
	if err != nil || a.RuntimeID.Valid {
		t.Fatalf("departed member's agent remains bound: %+v %v", a, err)
	}

}

func TestRuntimeSharingClaimAndReclaim(t *testing.T) {
	for _, reclaim := range []bool{false, true} {
		t.Run(fmt.Sprint("reclaim=", reclaim), func(t *testing.T) {
			ctx := context.Background()
			memberID := dbfx.User(t, "Shared claim member", "shared-claim-"+uuid.NewString()+"@example.com")
			dbfx.Member(t, testWorkspaceID, memberID, "member")
			runtimeID := createClaimReclaimRuntime(t, ctx, "Shared claim runtime")
			agentID, issueID := createClaimReclaimAgentAndIssue(t, ctx, runtimeID, "Shared claim agent")
			dbfx.Exec(t, `UPDATE agent SET owner_id = $1 WHERE id = $2`, memberID, agentID)
			dbfx.Exec(t, "UPDATE agent_runtime SET shared_with=ARRAY[$1::uuid] WHERE id=$2", memberID, runtimeID)
			taskID := seedQueuedIssueTask(t, ctx, agentID, runtimeID, issueID)
			if reclaim {
				dbfx.Exec(t, `UPDATE agent_task_queue SET status = 'dispatched', dispatched_at = now() - interval '10 minutes', prepare_lease_expires_at = NULL WHERE id = $1`, taskID)
			}
			req := newOwnerDaemonRequest(http.MethodPost, "/api/daemon/runtimes/"+runtimeID+"/tasks/claim", nil)
			var body struct {
				Task *struct {
					ID string `json:"id"`
				} `json:"task"`
			}
			testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(req, "runtimeId", runtimeID)).Want(http.StatusOK).JSON(&body)
			if body.Task == nil || body.Task.ID != taskID {
				t.Fatalf("shared member task not delivered: %+v", body.Task)
			}
		})
	}
}
