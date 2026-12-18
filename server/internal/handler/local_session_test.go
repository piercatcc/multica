package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/auth"
)

func localSessionRequest() *http.Request {
	r := httptest.NewRequest(http.MethodPost, "http://localhost:8080/auth/local", nil)
	r.RemoteAddr = "127.0.0.1:58100"
	r.Header.Set("X-Multica-Local", "1")
	return r
}

func TestPersonalLoginBoundary(t *testing.T) {
	p := &PersonalInstance{origins: []string{"http://localhost:3100", "https://remote.example"}}
	for _, tc := range []struct {
		name, peer, host, origin, forward string
		ok                                bool
	}{
		{"native", "127.0.0.1:1234", "localhost:8080", "", "", true},
		{"browser", "[::1]:8080", "[::1]:8080", "http://localhost:3100", "", true},
		{"proxy", "127.0.0.1:3289", "localhost:8080", "http://127.0.0.1:3100", "::1", true},
		{"remote peer", "192.0.2.1:345", "localhost", "http://localhost:3100", "", false},
		{"opaque origin", "127.0.0.1:34", "localhost", "null", "", false},
		{"untrusted frontend", "127.0.0.1:34", "localhost", "http://localhost:3101", "", false},
		{"external origin", "127.0.0.1:34", "localhost", "https://remote.example", "", false},
		{"remote host", "127.0.0.1:34", "example.org:8080", "http://localhost:3100", "", false},
		{"remote forwarded", "127.0.0.1:34", "localhost:8080", "http://localhost:3100", "192.0.2.1, 127.0.0.1", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := localSessionRequest()
			r.Host = tc.host
			r.RemoteAddr = tc.peer
			if tc.origin != "" {
				r.Header.Set("Origin", tc.origin)
			}
			if tc.forward != "" {
				r.Header.Set("X-Forwarded-For", tc.forward)
			}
			if p.allowsLogin(r) != tc.ok {
				t.Fatalf("expected allowed=%v", tc.ok)
			}
		})
	}
	r := localSessionRequest()
	r.Header.Del("X-Multica-Local")
	if p.allowsLogin(r) {
		t.Fatal("missing opt-in header was accepted")
	}
	r = localSessionRequest()
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	if p.allowsLogin(r) {
		t.Fatal("accepted a browser without Origin")
	}
}

func TestPersonalSessionAndScope(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	owner := personalAccountFixture(t)
	ws, err := testHandler.EnsurePersonalWorkspace(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM workspace WHERE id=$1", ws.ID)
	dbfx.Cleanup(t, "DELETE FROM member WHERE workspace_id=$1", ws.ID)
	dbfx.Cleanup(t, "DELETE FROM issue_status WHERE workspace_id=$1", ws.ID)
	uid := uuidToString(owner)
	id := uuidToString(ws.ID)
	other := dbfx.Workspace(t, "Hidden", "hidden-"+uid)
	dbfx.Member(t, other, uid, "owner")
	h := *testHandler
	h.Personal = &PersonalInstance{UserID: uid, WorkspaceID: id, Slug: ws.Slug}
	r := localSessionRequest()
	w := httptest.NewRecorder()
	h.LocalLogin(w, r)
	var response LoginResponse
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || response.User.ID != uid || response.Token == "" {
		t.Fatalf("personal login failed: HTTP %d", w.Code)
	}
	cookies := w.Result().Cookies()
	var found bool
	for _, c := range cookies {
		if c.Name == auth.AuthCookieName && c.HttpOnly && c.Value == response.Token {
			found = true
		}
	}
	if !found {
		t.Fatal("missing HttpOnly session")
	}
	for _, header := range []string{"Authorization", "X-Task-ID", "X-Agent-ID"} {
		r := localSessionRequest()
		r.Header.Set(header, "blocked")
		rec := httptest.NewRecorder()
		h.LocalLogin(rec, r)
		if rec.Code != 403 {
			t.Fatalf("credential upgrade with %s: %d", header, rec.Code)
		}
	}
	r = httptest.NewRequest("GET", "/api/workspaces", nil)
	r.Header.Set("X-User-ID", uid)
	w = httptest.NewRecorder()
	h.PersonalScope(http.HandlerFunc(h.ListWorkspaces)).ServeHTTP(w, r)
	var list []WorkspaceResponse
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &list) != nil || len(list) != 1 || list[0].ID != id {
		t.Fatalf("unexpected workspaces: %d", len(list))
	}
	for _, path := range []string{"/api/workspaces/" + other + "/members", "/api/issues?workspace_id=" + other, "/api/daemon/workspaces/" + other + "/repos", "/api/issues?workspace_slug=hidden-" + uid, "/api/me"} {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("X-User-ID", uid)
		if strings.HasSuffix(path, "/me") {
			r.Header.Set("X-User-ID", testUserID)
		}
		rec := httptest.NewRecorder()
		h.PersonalScope(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("unexpected foreign access") })).ServeHTTP(rec, r)
		if rec.Code != 404 && rec.Code != 401 {
			t.Fatalf("path %s got %d", path, rec.Code)
		}
	}
}
