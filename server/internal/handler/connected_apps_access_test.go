package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestConnectedApps_GatewayRechecksAccess(t *testing.T) {
	for _, change := range []string{"departed", "private", "archived"} {
		t.Run(change, func(t *testing.T) {
			f := newRemoteAppsFixture(t).appsFixture
			ctx := context.Background()
			if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "mobbin", "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
				t.Fatalf("attach: %d %s", w.Code, w.Body.String())
			}
			dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=$1, accountable_user_id=$1 WHERE id=$2`, f.member, f.taskID)
			if !f.h.CanActFor(ctx, parseUUID(testWorkspaceID), parseUUID(f.agentID), parseUUID(f.member)) {
				t.Fatal("member must initially be allowed to invoke the shared agent")
			}
			if code, response, isErr := f.gateway(t, f.token(t), "apps_list", nil); code != http.StatusOK || isErr {
				t.Fatalf("authorized call: %d %s", code, response)
			}
			switch change {
			case "departed":
				member, err := f.h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: parseUUID(f.member), WorkspaceID: parseUUID(testWorkspaceID)})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := f.h.revokeAndRemoveMember(ctx, member.WorkspaceID, member.UserID, member.ID, parseUUID(testUserID)); err != nil {
					t.Fatal(err)
				}
				var status string
				dbfx.QueryRow(t, `SELECT status FROM agent_task_queue WHERE id=$1`, f.taskID).Scan(&status)
				if status != "cancelled" {
					t.Fatalf("task the departed member started = %s, want cancelled", status)
				}
				// The daemon may not have seen the cancellation yet; the
				// gateway must refuse the still-running task on its own.
				dbfx.Exec(t, `UPDATE agent_task_queue SET status='running', completed_at=NULL WHERE id=$1`, f.taskID)
			case "private":
				dbfx.Exec(t, `UPDATE agent SET permission_mode='private' WHERE id=$1`, f.agentID)
			case "archived":
				dbfx.Exec(t, `UPDATE agent SET archived_at=now() WHERE id=$1`, f.agentID)
			}
			var status string
			dbfx.QueryRow(t, `SELECT status FROM agent_task_queue WHERE id=$1`, f.taskID).Scan(&status)
			if status != "running" && status != "dispatched" {
				t.Fatalf("task must still be active to exercise gateway revocation, got %s", status)
			}
			if code, response, _ := f.gateway(t, f.token(t), "apps_list", nil); code != http.StatusUnauthorized {
				t.Fatalf("revoked call: %d %s", code, response)
			}
		})
	}
}

// The gateway authenticates with its own run token, so it must apply
// ACCESS_ALLOWED_EMAILS to the run's originator itself: a run started before
// the originator was removed from the list stops reaching connected apps.
func TestConnectedApps_GatewayAppliesAccessAllowlist(t *testing.T) {
	f := newRemoteAppsFixture(t).appsFixture
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "mobbin", "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
		t.Fatalf("attach: %d %s", w.Code, w.Body.String())
	}
	lookup := func(ctx context.Context, userID string) (string, error) {
		user, err := f.h.Queries.GetUser(ctx, parseUUID(userID))
		if err != nil {
			return "", err
		}
		return user.Email, nil
	}
	setAllowlist := func(raw string) {
		a, err := auth.ParseAccessAllowlist(raw, lookup)
		if err != nil {
			t.Fatal(err)
		}
		auth.SetAccessAllowlist(a)
	}
	t.Cleanup(func() { auth.SetAccessAllowlist(nil) })

	setAllowlist("*@multica.ai")
	if code, response, isErr := f.gateway(t, f.token(t), "apps_list", nil); code != http.StatusOK || isErr {
		t.Fatalf("listed originator: %d %s", code, response)
	}
	setAllowlist("*@allowed.example")
	if code, response, _ := f.gateway(t, f.token(t), "apps_list", nil); code != http.StatusUnauthorized {
		t.Fatalf("unlisted originator: %d %s", code, response)
	}
}

func TestConnectedApps_SystemRunCannotBorrowPersonalAccount(t *testing.T) {
	f := newRemoteAppsFixture(t)
	f.connect(t, testUserID)
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "mobbin", "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
		t.Fatalf("attach: %d", w.Code)
	}
	dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=NULL WHERE id=$1`, f.taskID)
	if code, response, _ := f.gateway(t, f.token(t), "apps_list", nil); code == http.StatusOK && strings.Contains(response, `"status": "connected"`) {
		t.Fatal("system run used a personal account")
	}
}

func TestConnectedApps_GatewayRequiresInvocationAuthorizer(t *testing.T) {
	for _, principal := range []string{"human", "system"} {
		t.Run(principal, func(t *testing.T) {
			f := newRemoteAppsFixture(t).appsFixture
			if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "mobbin", "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
				t.Fatalf("attach: %d %s", w.Code, w.Body.String())
			}
			if principal == "system" {
				dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=NULL WHERE id=$1`, f.taskID)
			}
			f.h.ConnectedApps.SetResumer(nil)
			if code, response, _ := f.gateway(t, f.token(t), "apps_list", nil); code != http.StatusUnauthorized {
				t.Fatalf("call without invocation authorizer: %d %s", code, response)
			}
		})
	}
}

func TestConnectedApps_RestoreSavedAccess(t *testing.T) {
	f := newRemoteAppsFixture(t)
	f.connect(t, testUserID)
	ctx := context.Background()
	for _, owner := range []pgtype.UUID{{}, parseUUID(testUserID), parseUUID(f.member)} {
		if _, err := f.h.Queries.UpsertAppActionRule(ctx, db.UpsertAppActionRuleParams{
			WorkspaceID: parseUUID(testWorkspaceID), OwnerUserID: owner, ToolkitSlug: "mobbin",
			ActionClass: "send", Policy: "block", UpdatedBy: parseUUID(testUserID),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "mobbin", "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
		t.Fatalf("attach: %d %s", w.Code, w.Body.String())
	}
	var before AppsOverviewResponse
	testutil.Call(t, f.h.GetAppsOverview, appsReqAs(t, testUserID, http.MethodGet, "/api/apps", nil)).Want(http.StatusOK).JSON(&before)
	if len(before.Team) != 0 || len(before.Personal) != 1 || !before.Personal[0].ActionsBlocked {
		t.Fatalf("saved restrictions are not visible: %+v", before)
	}
	rules := []map[string]string{}
	for _, class := range connectedapps.Classes {
		rules = append(rules, map[string]string{"action_class": class, "policy": "allow"})
	}
	previous := f.h.TxStarter
	f.h.TxStarter = rollbackOnCommitTxStarter{pool: testPool}
	testutil.Call(t, f.h.UpdateAppRules, appsReqAs(t, testUserID, http.MethodPut, "/api/apps/rules?toolkit_slug=mobbin&scope=personal", map[string]any{"rules": rules})).Want(http.StatusInternalServerError)
	f.h.TxStarter = previous
	if n := dbfx.Count(t, `SELECT count(*) FROM app_action_rule WHERE workspace_id=$1 AND owner_user_id=$2 AND policy='block'`, testWorkspaceID, testUserID); n != 1 {
		t.Fatal("failed restore partially changed the account's rules")
	}
	// Restoring a personal account changes only the caller's rules.
	testutil.Call(t, f.h.UpdateAppRules, appsReqAs(t, testUserID, http.MethodPut, "/api/apps/rules?toolkit_slug=mobbin&scope=personal", map[string]any{"rules": rules})).Want(http.StatusOK)
	var after AppsOverviewResponse
	testutil.Call(t, f.h.GetAppsOverview, appsReqAs(t, testUserID, http.MethodGet, "/api/apps", nil)).Want(http.StatusOK).JSON(&after)
	if after.Personal[0].ActionsBlocked || len(after.Team) != 0 {
		t.Fatalf("restore crossed account scopes: %+v", after)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM app_action_rule WHERE workspace_id=$1 AND owner_user_id=$2 AND policy='block'`, testWorkspaceID, f.member); n != 1 {
		t.Fatal("another member's restriction was changed")
	}
	testutil.Call(t, f.h.UpdateAppRules, appsReqAs(t, f.member, http.MethodPut, "/api/apps/rules?toolkit_slug=mobbin&scope=team", map[string]any{"rules": rules})).Want(http.StatusBadRequest)
	testutil.Call(t, f.h.UpdateAppRules, appsReqAs(t, testUserID, http.MethodPut, "/api/apps/rules?toolkit_slug=mobbin&scope=team", map[string]any{"rules": rules})).Want(http.StatusBadRequest)

	// Even an empty saved catalog can be recovered without reconnecting.
	testutil.Call(t, f.h.UpdateAppSettings, appsReqAs(t, testUserID, http.MethodPut, "/api/apps/settings", map[string]any{"catalog_mode": "custom", "allowed_toolkits": []string{}})).Want(http.StatusOK)
	testutil.Call(t, f.h.GetAppsOverview, appsReqAs(t, testUserID, http.MethodGet, "/api/apps", nil)).Want(http.StatusOK).JSON(&after)
	if after.CatalogMode != "custom" {
		t.Fatal("saved empty catalog must remain visible until restored")
	}
	testutil.Call(t, f.h.UpdateAppSettings, appsReqAs(t, f.member, http.MethodPut, "/api/apps/settings", map[string]any{"catalog_mode": "all"})).Want(http.StatusForbidden)
	testutil.Call(t, f.h.UpdateAppSettings, appsReqAs(t, testUserID, http.MethodPut, "/api/apps/settings", map[string]any{"catalog_mode": "all"})).Want(http.StatusOK)
	testutil.Call(t, f.h.GetAppsOverview, appsReqAs(t, testUserID, http.MethodGet, "/api/apps", nil)).Want(http.StatusOK).JSON(&after)
	if after.CatalogMode != "all" || len(after.Team) != 0 || len(after.AgentApps) != 1 {
		t.Fatalf("restore did not preserve the connected apps: %+v", after)
	}
}
