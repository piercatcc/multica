package main

import (
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
)

// Check the route table directly. Authentication can return 401 for an
// unknown workspace path before the router reaches a handler.
func TestRemovedRoutes(t *testing.T) {
	router := NewRouter(nil, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil)
	localLogin := false
	remaining := map[string]bool{"lark": false, "weixin": false}
	err := chi.Walk(router.(chi.Routes), func(method, path string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		route := method + " " + strings.TrimSuffix(path, "/")
		switch route {
		case "POST /auth/local":
			localLogin = true
		case "POST /auth/send-code", "POST /auth/verify-code", "POST /auth/google", "POST /auth/logout", "POST /api/workspaces", "DELETE /api/workspaces/{id}", "PUT /api/workspaces/{id}/pin":
			t.Errorf("unexpected route %s", route)
		}
		if strings.HasPrefix(path, "/api/projects/") && strings.HasSuffix(path, "/subscription") {
			t.Errorf("unexpected project subscription route: %s", path)
		}
		for _, part := range []string{
			"/me/deletion/", "/integrations/composio/", "/collaborators/", "/theme-store/", "/qoder/", "/autopilots/usage/", "/storage-usage/",
			"/revoke-workspace-access/", "/feedback/", "/onboarding/", "/agents/mika/", "/leave/", "/subscribers/", "/reactions/",
			"/cloud-billing/", "/cloud-subscriptions/", "/webhooks/stripe/",
			"/wecom/", "/dingtalk/", "/collab-ticket/", "/share-links/", "/invitations/", "/apps/team/",
			"/slack/", "/telegram/", "/project-folders/", "/client-usage/",
			"/site/star/", "/me/star-prompt/", "/me/whats-new/", "/contact-sales/", "/cloud-waitlist/",
		} {
			if strings.Contains(path+"/", part) {
				t.Errorf("unexpected route %s %s", method, path)
			}
		}
		for channel := range remaining {
			if method == http.MethodGet && strings.HasSuffix(path, "/"+channel+"/installations") {
				remaining[channel] = true
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !localLogin {
		t.Error("missing local login route")
	}
	for channel, found := range remaining {
		if !found {
			t.Errorf("missing installation list for %s", channel)
		}
	}
}
