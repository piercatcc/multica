package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestDaemonAuth_MissingAuth(t *testing.T) {
	mw := DaemonAuth(nil)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("next must not be called")
	}))
	req := httptest.NewRequest("POST", "/api/daemon/heartbeat", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

// TestDaemonAuth_StripsForgedAgentIdentityHeaders mirrors
// TestAuth_StripsForgedAgentIdentityHeaders on the daemon chain, so a handler
// reachable through either middleware gets the same guarantee. The daemon's
// own endpoints carry task ids in the request body, never in these headers,
// so the strip costs the daemon nothing. MUL-3428.
func TestDaemonAuth_StripsForgedAgentIdentityHeaders(t *testing.T) {

	const rawToken = "mdt_agent_header_strip_test"

	var gotAgentID, gotTaskID string
	mw := DaemonAuth(db.New(patTestDB{scopes: []string{"full"}}))
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAgentID = r.Header.Get("X-Agent-ID")
		gotTaskID = r.Header.Get("X-Task-ID")
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest("POST", "/api/daemon/heartbeat", nil)
	req.Header.Set("Authorization", "Bearer "+rawToken)
	req.Header.Set("X-Agent-ID", "11111111-1111-1111-1111-111111111111")
	req.Header.Set("X-Task-ID", "22222222-2222-2222-2222-222222222222")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if gotAgentID != "" || gotTaskID != "" {
		t.Fatalf("agent identity headers must be cleared on the mdt_ path, got agent=%q task=%q", gotAgentID, gotTaskID)
	}
}

// TestDaemonAuth_StripsClientSuppliedUserID: a daemon token carries no user,
// so the user identity a handler reads must be empty on the mdt_ path rather
// than whatever the client sent. The PAT branch still stamps its own user.
func TestDaemonAuth_StripsClientSuppliedUserID(t *testing.T) {

	const rawToken = "mdt_user_header_strip_test"

	const rawPAT = "mul_user_header_strip_test"

	var gotUserID string
	mw := DaemonAuth(db.New(patTestDB{scopes: []string{"full"}}))
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotUserID = r.Header.Get("X-User-ID")
		w.WriteHeader(http.StatusOK)
	}))

	for _, tc := range []struct{ token, want string }{
		{rawToken, ""},
		{rawPAT, "00000000-0000-0000-0000-000000000042"},
	} {
		gotUserID = "unset"
		req := httptest.NewRequest("GET", "/api/daemon/workspaces", nil)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		req.Header.Set("X-User-ID", "11111111-1111-1111-1111-111111111111")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: expected 200, got %d: %s", tc.token, w.Code, w.Body.String())
		}
		if gotUserID != tc.want {
			t.Fatalf("%s: X-User-ID = %q, want %q", tc.token, gotUserID, tc.want)
		}
	}
}

func TestDaemonAuth_InvalidMDT_NilQueries(t *testing.T) {
	mw := DaemonAuth(nil) // no caches, no DB
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("next must not be called")
	}))
	req := httptest.NewRequest("POST", "/api/daemon/heartbeat", nil)
	req.Header.Set("Authorization", "Bearer mdt_unknown")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestDaemonAuth_StripsClientSuppliedActorSource(t *testing.T) {

	const rawToken = "mdt_strip_test"

	var gotActorSource string
	mw := DaemonAuth(db.New(patTestDB{scopes: []string{"full"}}))
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotActorSource = r.Header.Get("X-Actor-Source")
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest("POST", "/api/daemon/heartbeat", nil)
	req.Header.Set("Authorization", "Bearer "+rawToken)
	// Forged value the client tries to smuggle in.
	req.Header.Set("X-Actor-Source", "task_token")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if gotActorSource != "" {
		t.Fatalf("X-Actor-Source must be cleared on the mdt_ path, got %q", gotActorSource)
	}
}
