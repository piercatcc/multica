package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// MUL-9284: only the member list opens a private project. Its lead is as free
// as any project's (a person, an agent or nobody), so who manages the member
// list is settled apart from it: see canManageProjectAccess.

type projectLead struct{ leadType, leadID string }

func loadProjectLead(t *testing.T, projectID string) projectLead {
	t.Helper()
	var leadType, leadID *string
	if err := testPool.QueryRow(context.Background(),
		`SELECT lead_type, lead_id::text FROM project WHERE id = $1`, projectID).Scan(&leadType, &leadID); err != nil {
		t.Fatalf("load project lead: %v", err)
	}
	var out projectLead
	if leadType != nil {
		out.leadType = *leadType
	}
	if leadID != nil {
		out.leadID = *leadID
	}
	return out
}

func projectMemberIDs(t *testing.T, projectID string) map[string]bool {
	t.Helper()
	rows, err := testPool.Query(context.Background(), `SELECT user_id::text FROM project_member WHERE project_id = $1`, projectID)
	if err != nil {
		t.Fatalf("list project members: %v", err)
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		out[id] = true
	}
	return out
}

func updateProjectAs(t *testing.T, userID, projectID string, body map[string]any) *testutil.Response {
	t.Helper()
	req := withURLParam(asUser(newRequest(http.MethodPut, "/api/projects/"+projectID, body), userID), "id", projectID)
	return testutil.Call(t, testHandler.UpdateProject, req)
}

// The unread badge is computed in SQL, apart from the request-level hidden
// set, so it needs its own proof that a role no longer counts.
func TestPrivateProjectUnreadCountIgnoresWorkspaceRole(t *testing.T) {
	f := newPrivateProjectFixture(t)
	count := func(userID string) int64 {
		t.Helper()
		var resp struct {
			Count int64 `json:"count"`
		}
		req := asUser(newRequest(http.MethodGet, "/api/inbox/unread-count", nil), userID)
		testutil.Call(t, inboxWorkspaceHandler(testHandler.CountUnreadInbox), req).Want(http.StatusOK).JSON(&resp)
		return resp.Count
	}
	before := count(f.outsideAdmin)
	// Delivered while the admin's role still let them see the project.
	insertSecretInboxItem(t, f, f.outsideAdmin)
	if got := count(f.outsideAdmin); got != before {
		t.Fatalf("admin outside the project: unread count = %d, want %d (private notification not counted)", got, before)
	}
	addProjectMemberRow(t, f.projectID, f.outsideAdmin)
	if got := count(f.outsideAdmin); got != before+1 {
		t.Fatalf("admin in the member list: unread count = %d, want %d", got, before+1)
	}
}

// The unread summary picks each issue's newest row first and checks
// visibility only on the unread ones (MUL-11272). Every row of an issue shares
// its visibility, so the counts must equal checking each row: a hidden issue
// never counts, whatever its rows' read state, and a visible one counts only
// while its newest row is unread.
func TestUnreadSummaryChecksVisibilityOnIssueGroups(t *testing.T) {
	f := newPrivateProjectFixture(t)
	guest := createPlainMember(t, f.marker+"-guest@multica.test")
	dbfx.Exec(t, `UPDATE member SET role = 'guest' WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, guest)
	addProjectMemberRow(t, f.projectID, guest)
	secretRead := dbfx.Issue(t, f.marker+" secret read issue", testutil.Cols{"project_id": f.projectID})
	publicRead := dbfx.Issue(t, f.marker+" public read issue")

	// notify writes one row per read state, oldest first; an empty issueID
	// writes a row without an issue.
	notify := func(recipient, issueID string, reads ...bool) {
		t.Helper()
		for n, read := range reads {
			cols := testutil.Cols{
				"workspace_id": testWorkspaceID, "recipient_type": "member", "recipient_id": recipient,
				"type": "mentioned", "severity": "info", "title": f.marker + " summary", "read": read,
				"created_at": testutil.Raw(fmt.Sprintf("now() - interval '%d minutes'", len(reads)-n)),
			}
			if issueID != "" {
				cols["issue_id"] = issueID
			}
			dbfx.Insert(t, "inbox_item", cols)
		}
	}
	for _, user := range []string{f.insider, f.outsider, guest} {
		notify(user, f.secretIssue, true, false) // newest unread
		notify(user, secretRead, false, true)    // older unread, newest read
		notify(user, f.publicIssue, true, false) // newest unread
		notify(user, publicRead, false, true)    // older unread, newest read
		notify(user, "", false)
	}

	for _, tc := range []struct {
		name string
		user string
		want int64
	}{
		{"project member", f.insider, 3},  // secret, public, no issue
		{"outside member", f.outsider, 2}, // public, no issue
		{"guest", guest, 1},               // secret: only its project's issues
	} {
		var summary []InboxWorkspaceUnreadResponse
		testutil.Call(t, testHandler.UnreadInboxSummary, asUser(newRequest(http.MethodGet, "/api/inbox/unread-summary", nil), tc.user)).
			Want(http.StatusOK).JSON(&summary)
		if len(summary) != 1 || summary[0].WorkspaceID != testWorkspaceID || summary[0].Count != tc.want {
			t.Errorf("%s: unread summary = %+v, want %d in the workspace", tc.name, summary, tc.want)
		}
	}
}

// Who manages a private project's member list when no workspace owner or
// admin is on it: the lead if a person on the list, else the creator if on
// the list, else whoever has been on it longest.
func TestSearchIndexCopyFromRoleBasedAccessIsRebuilt(t *testing.T) {
	f := newPrivateProjectFixture(t)
	current := searchIndexManifest(t, testWorkspaceID).Cursor
	issued, err := decodeSearchIndexCursor(current)
	if err != nil {
		t.Fatalf("decode manifest cursor: %v", err)
	}
	if issued.AccessRules != searchIndexAccessRules {
		t.Fatalf("manifest cursor access rules = %d, want %d", issued.AccessRules, searchIndexAccessRules)
	}
	raw, _ := json.Marshal(map[string]any{"v": searchIndexCursorVersion, "s": issued.Since})
	legacy := base64.RawURLEncoding.EncodeToString(raw)

	changes := func(userID, cursor string) *testutil.Response {
		req := asUser(searchIndexRequest(http.MethodPost, "/api/search-index/changes", testWorkspaceID, map[string]any{"cursor": cursor}), userID)
		return testutil.Call(t, testHandler.ListSearchIndexChanges, req)
	}

	// The admin is not on the member list: whatever the old copy holds of the
	// project has to go, and a copy built under the current rules is fine.
	changes(f.outsideAdmin, legacy).Want(http.StatusGone)
	changes(f.outsideAdmin, current).Want(http.StatusOK)

	// Someone who sees every project has nothing to drop: the old cursor
	// keeps working and comes back as a current one.
	var resp SearchIndexChangesResponse
	changes(f.insider, legacy).Want(http.StatusOK).JSON(&resp)
	next, err := decodeSearchIndexCursor(resp.Cursor)
	if err != nil {
		t.Fatalf("decode returned cursor: %v", err)
	}
	if next.AccessRules != searchIndexAccessRules {
		t.Errorf("returned cursor access rules = %d, want %d", next.AccessRules, searchIndexAccessRules)
	}
}
