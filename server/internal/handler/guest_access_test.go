package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A guest reads the workspace it is in through GET /api/workspaces/{id} and
// GET /api/workspaces. Both show it the workspace's name and look, and none of
// the agent instructions, repositories or settings that configure it.
func TestGuestWorkspaceResponseOmitsConfiguration(t *testing.T) {
	suffix := uuid.NewString()[:8]
	workspaceID := dbfx.Workspace(t, "Guest shell "+suffix, "guest-shell-"+suffix, testutil.Cols{
		"context":  "internal agent instructions",
		"settings": `{"github_enabled": true, "github_pr_sidebar_enabled": false, "internal_flag": "x"}`,
		"repos":    `[{"url": "https://github.com/acme/private"}]`,
	})
	dbfx.Cleanup(t, `DELETE FROM member WHERE workspace_id = $1`, workspaceID)
	dbfx.Member(t, workspaceID, testUserID, "owner")
	guest := dbfx.User(t, "Shell guest", "shell-guest-"+suffix+"@multica.test")
	dbfx.Member(t, workspaceID, guest, "guest")
	member := dbfx.User(t, "Shell member", "shell-member-"+suffix+"@multica.test")
	dbfx.Member(t, workspaceID, member, "member")

	get := func(userID string) WorkspaceResponse {
		t.Helper()
		var ws WorkspaceResponse
		req := withURLParam(asUser(newRequest(http.MethodGet, "/api/workspaces/"+workspaceID, nil), userID), "id", workspaceID)
		handler := middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id")(http.HandlerFunc(testHandler.GetWorkspace))
		testutil.Call(t, handler.ServeHTTP, req).Want(http.StatusOK).JSON(&ws)
		return ws
	}
	list := func(userID string) WorkspaceResponse {
		t.Helper()
		var all []WorkspaceResponse
		testutil.Call(t, testHandler.ListWorkspaces, asUser(newRequest(http.MethodGet, "/api/workspaces", nil), userID)).
			Want(http.StatusOK).JSON(&all)
		for _, ws := range all {
			if ws.ID == workspaceID {
				return ws
			}
		}
		t.Fatalf("workspace %s missing from the list", workspaceID)
		return WorkspaceResponse{}
	}

	for name, ws := range map[string]WorkspaceResponse{"get": get(guest), "list": list(guest)} {
		if ws.Name != "Guest shell "+suffix || ws.Slug != "guest-shell-"+suffix {
			t.Errorf("guest %s: identity = %q %q", name, ws.Name, ws.Slug)
		}
		if ws.Context != nil {
			t.Errorf("guest %s: context = %q, want null", name, *ws.Context)
		}
		if repos, _ := ws.Repos.([]any); len(repos) != 0 {
			t.Errorf("guest %s: repos = %v, want empty", name, ws.Repos)
		}
		settings, _ := ws.Settings.(map[string]any)
		if fmt.Sprint(settings) != "map[github_enabled:true github_pr_sidebar_enabled:false]" {
			t.Errorf("guest %s: settings = %v, want only the GitHub display flags", name, ws.Settings)
		}
	}

	for _, viewer := range []struct{ name, userID string }{{"owner", testUserID}, {"member", member}} {
		for name, ws := range map[string]WorkspaceResponse{"get": get(viewer.userID), "list": list(viewer.userID)} {
			settings, _ := ws.Settings.(map[string]any)
			if repos, _ := ws.Repos.([]any); ws.Context == nil || len(repos) != 1 || settings["internal_flag"] != "x" {
				t.Errorf("%s %s: want the full workspace, got context=%v repos=%v settings=%v", viewer.name, name, ws.Context, ws.Repos, ws.Settings)
			}
		}
	}
}

// A guest's grants on a private project are listed and changed only by those
// who can see that project, owners and admins included (MUL-9284). Changing a
// guest's projects without seeing one of them leaves the guest in it.
func TestUnknownMemberRoleGrantsNothing(t *testing.T) {
	ctx := context.Background()
	if err := testutil.ExecDDL(ctx, testPool, `ALTER TABLE member DROP CONSTRAINT IF EXISTS member_role_check,
		ADD CONSTRAINT member_role_check CHECK (role IN ('owner', 'admin', 'member', 'guest', 'future_role')) NOT VALID`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM member WHERE role = 'future_role'`)
		if err := testutil.ExecDDL(context.Background(), testPool, `ALTER TABLE member DROP CONSTRAINT IF EXISTS member_role_check,
			ADD CONSTRAINT member_role_check CHECK (role IN ('owner', 'admin', 'member', 'guest')) NOT VALID`); err != nil {
			t.Errorf("restore member role check: %v", err)
		}
	})
	user := createPlainMember(t, fmt.Sprintf("future-role-%s@multica.test", uuid.NewString()[:8]))
	ok := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }
	guestRequest(t, ok, user, http.MethodGet, "/api/projects", nil).Want(http.StatusNoContent)

	dbfx.Exec(t, `UPDATE member SET role = 'future_role' WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, user)

	for _, path := range []string{"/api/projects", "/api/issues", "/api/agents"} {
		if rec := guestRequest(t, ok, user, http.MethodGet, path, nil); rec.Code != http.StatusNotFound {
			t.Errorf("GET %s with an unknown role = %d, want 404", path, rec.Code)
		}
	}
	var all []WorkspaceResponse
	testutil.Call(t, testHandler.ListWorkspaces, asUser(newRequest(http.MethodGet, "/api/workspaces", nil), user)).
		Want(http.StatusOK).JSON(&all)
	for _, ws := range all {
		if ws.ID == testWorkspaceID {
			t.Error("workspace list includes a workspace where the role is unknown")
		}
	}
	rows, err := testHandler.Queries.GetRealtimeMemberships(ctx, db.GetRealtimeMembershipsParams{
		UserIds: []pgtype.UUID{parseUUID(user)}, WorkspaceIds: []pgtype.UUID{parseUUID(testWorkspaceID)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 0 {
		t.Error("realtime admits a member with an unknown role")
	}

	// Nor does it get workspace data through the account-level reads: the
	// daemon's workspace list, notifications, and the unread summary, which
	// still lists the workspace where the person is a member.
	other := dbfx.Workspace(t, "Future role other "+uuid.NewString()[:8], "future-role-"+uuid.NewString()[:8])
	dbfx.Cleanup(t, `DELETE FROM member WHERE workspace_id = $1`, other)
	dbfx.Member(t, other, user, "member")
	daemonWorkspaces, err := testHandler.Queries.ListDaemonWorkspaces(ctx, parseUUID(user))
	if err != nil {
		t.Fatal(err)
	}
	if len(daemonWorkspaces) != 1 || uuidToString(daemonWorkspaces[0].ID) != other {
		t.Errorf("daemon workspaces = %v, want only the workspace where the role is known", daemonWorkspaces)
	}
	if _, err := testHandler.Queries.CreateInboxItem(ctx, db.CreateInboxItemParams{
		ID: parseUUID(uuid.NewString()), WorkspaceID: parseUUID(testWorkspaceID), RecipientType: "member",
		RecipientID: parseUUID(user), Type: "mentioned", Severity: "info", Title: "future role",
	}); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("deliver to a member with an unknown role: err = %v, want no row written", err)
	}
	for _, ws := range []string{testWorkspaceID, other} {
		dbfx.Insert(t, "inbox_item", testutil.Cols{
			"workspace_id": ws, "recipient_type": "member", "recipient_id": user,
			"type": "mentioned", "severity": "info", "title": "unread",
		})
	}
	var summary []InboxWorkspaceUnreadResponse
	testutil.Call(t, testHandler.UnreadInboxSummary, asUser(newRequest(http.MethodGet, "/api/inbox/unread-summary", nil), user)).
		Want(http.StatusOK).JSON(&summary)
	if len(summary) != 1 || summary[0].WorkspaceID != other {
		t.Errorf("unread summary = %+v, want only the workspace where the role is known", summary)
	}
}

// A pending guest invitation reserves no member slot, so a joiner holding one
// who comes in through a member share link takes a new slot, and cannot take
// one another invitation reserved.
func TestGuestCannotReadWorkspaceConfigThroughDaemonRoutes(t *testing.T) {
	setHandlerTestWorkspaceRepos(t, []map[string]string{{"url": "git@example.com:acme/private.git"}})
	marker := fmt.Sprintf("daemon-guest-%d", time.Now().UnixNano())
	guest := createPlainMember(t, marker+"@multica.test")
	dbfx.Exec(t, `UPDATE member SET role = 'guest' WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, guest)
	member := createPlainMember(t, marker+"-member@multica.test")
	path := "/api/daemon/workspaces/" + testWorkspaceID + "/repos"

	readRepos := func(req *http.Request) *testutil.Response {
		t.Helper()
		return testutil.Call(t, testHandler.GetDaemonWorkspaceRepos, withURLParam(req, "workspaceId", testWorkspaceID))
	}
	guestToken := func(method, path string, body any) *http.Request {
		req := newDaemonTokenRequest(method, path, body, testWorkspaceID, marker)
		return req.WithContext(middleware.WithDaemonTokenOwnerID(req.Context(), guest))
	}
	guestPAT := func() *http.Request { return asUser(newRequest(http.MethodGet, path, nil), guest) }

	readRepos(guestPAT()).Want(http.StatusForbidden)
	readRepos(guestToken(http.MethodGet, path, nil)).Want(http.StatusNotFound)
	readRepos(asUser(newRequest(http.MethodGet, path, nil), member)).Want(http.StatusOK)
	readRepos(newDaemonTokenRequest(http.MethodGet, path, nil, testWorkspaceID, "owner-daemon")).Want(http.StatusOK)
	if testHandler.verifyDaemonWorkspaceAccess(guestPAT(), testWorkspaceID) {
		t.Error("the batch daemon check admits a guest")
	}

	// A daemon token whose owner is now a guest still registers its runtimes
	// but gets none of the workspace's repositories or settings.
	dbfx.Cleanup(t, `DELETE FROM agent_runtime WHERE daemon_id = $1`, marker)
	var registered map[string]any
	rec := testutil.Call(t, testHandler.DaemonRegister, guestToken(http.MethodPost, "/api/daemon/register", map[string]any{
		"workspace_id": testWorkspaceID,
		"daemon_id":    marker,
		"device_name":  "guest-device",
		"runtimes":     []map[string]any{{"name": "guest-runtime", "type": "claude", "version": "1.0.0", "status": "online"}},
	})).Want(http.StatusOK)
	if err := json.NewDecoder(rec.Body).Decode(&registered); err != nil {
		t.Fatal(err)
	}
	if repos, _ := registered["repos"].([]any); len(repos) != 0 || registered["settings"] != nil {
		t.Errorf("guest-owned registration returned repos=%v settings=%v, want none", registered["repos"], registered["settings"])
	}

	t.Run("membership cache", func(t *testing.T) {
		installFreshMembershipCache(t)
		ctx := context.Background()
		testHandler.verifyDaemonWorkspaceAccess(guestPAT(), testWorkspaceID)
		if testHandler.MembershipCache.Get(ctx, guest, testWorkspaceID) {
			t.Error("a guest was cached as a member")
		}
		// An entry written before this rule, or by a missed path, still
		// does not open the configuration.
		testHandler.MembershipCache.Set(ctx, guest, testWorkspaceID)
		readRepos(guestPAT()).Want(http.StatusNotFound)
	})
}
