package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestIssueSubscribersIncludeProjectSubscribers(t *testing.T) {
	f := newPrivateProjectFixture(t)
	ctx := context.Background()
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM project_subscriber WHERE project_id = $1`, f.projectID)
		testPool.Exec(context.Background(), `DELETE FROM issue_subscriber WHERE issue_id = $1`, f.secretIssue)
	})
	// The outsider's row stands for a member who lost access after
	// subscribing, the admin's for one whose role used to be enough.
	for _, userID := range []string{f.insider, f.outsider, f.outsideAdmin, testUserID} {
		if _, err := testPool.Exec(ctx, `
			INSERT INTO project_subscriber (workspace_id, project_id, user_id) VALUES ($1, $2, $3)
		`, testWorkspaceID, f.projectID, userID); err != nil {
			t.Fatal(err)
		}
	}

	issuePath := "/api/issues/" + f.secretIssue
	reasons := func() map[string][]string {
		t.Helper()
		var resp []SubscriberResponse
		req := withURLParam(asUser(newRequest(http.MethodGet, issuePath+"/subscription", nil), f.insider), "id", f.secretIssue)
		testutil.Call(t, testHandler.ListIssueSubscribers, req).Want(http.StatusOK).JSON(&resp)
		got := map[string][]string{}
		for _, s := range resp {
			got[s.UserID] = append(got[s.UserID], s.Reason)
		}
		return got
	}
	act := func(h http.HandlerFunc, path, userID string) {
		t.Helper()
		req := withURLParam(asUser(newRequest(http.MethodPost, path, nil), userID), "id", f.secretIssue)
		testutil.Call(t, h, req).Want(http.StatusOK)
	}
	optOutScope := func(userID string) string {
		t.Helper()
		var scope string
		if err := testPool.QueryRow(ctx, `
			SELECT opt_out_scope FROM issue_subscriber
			WHERE issue_id = $1 AND user_type = 'member' AND user_id = $2 AND unsubscribed_at IS NOT NULL
		`, f.secretIssue, userID).Scan(&scope); err != nil {
			t.Fatalf("opt-out for %s: %v", userID, err)
		}
		return scope
	}

	got := reasons()
	if r := got[f.insider]; len(r) != 1 || r[0] != "project" {
		t.Fatalf("insider reasons = %v, want [project]", r)
	}
	if r, ok := got[f.outsider]; ok {
		t.Fatalf("outsider listed with %v; they cannot see the project", r)
	}
	if r, ok := got[f.outsideAdmin]; ok {
		t.Fatalf("workspace admin outside the project listed with %v; the role does not let them see it", r)
	}

	// Leaving the issue persists an opt-out although no row existed.
	act(testHandler.UnsubscribeFromIssue, issuePath+"/unsubscribe", f.insider)
	if r, ok := reasons()[f.insider]; ok {
		t.Fatalf("insider still listed with %v after leaving the issue", r)
	}
	if scope := optOutScope(f.insider); scope != "issue" {
		t.Fatalf("insider opt-out scope = %q, want issue", scope)
	}

	// An existing subtree opt-out is not narrowed by a second unsubscribe.
	if _, err := testPool.Exec(ctx, `
		INSERT INTO issue_subscriber (issue_id, user_type, user_id, reason, unsubscribed_at, opt_out_scope)
		VALUES ($1, 'member', $2, 'manual', now(), 'subtree')
	`, f.secretIssue, testUserID); err != nil {
		t.Fatal(err)
	}
	act(testHandler.UnsubscribeFromIssue, issuePath+"/unsubscribe", testUserID)
	if scope := optOutScope(testUserID); scope != "subtree" {
		t.Fatalf("owner opt-out scope = %q, want subtree", scope)
	}

	// Subscribing explicitly brings the member back once, as a direct row.
	act(testHandler.SubscribeToIssue, issuePath+"/subscribe", f.insider)
	if r := reasons()[f.insider]; len(r) != 1 || r[0] != "manual" {
		t.Fatalf("insider reasons after explicit subscribe = %v, want [manual]", r)
	}
}
