package handler

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestLocalFolderBoundary(t *testing.T) {
	h := &Handler{Personal: &PersonalInstance{UserID: "owner", origins: []string{"http://localhost:3100"}}}
	for _, tc := range []struct{ origin, user, actor string }{
		{"", "owner", ""},
		{"http://localhost:3101", "owner", ""},
		{"http://localhost:3100", "other", ""},
		{"http://localhost:3100", "owner", "task_token"},
	} {
		req := localSessionRequest()
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("X-User-ID", tc.user)
		req.Header.Set("X-Actor-Source", tc.actor)
		rec := httptest.NewRecorder()
		RequireHumanActor(http.HandlerFunc(h.LocalFolder)).ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("unexpected response %d", rec.Code)
		}
	}
}

func TestSelectedFolder(t *testing.T) {
	if selectedFolder("")["reason"] != "cancelled" || selectedFolder("relative")["reason"] != "invalid" {
		t.Fatal("invalid selection accepted")
	}
	dir := t.TempDir()
	sub := filepath.Join(dir, "nested folder")
	if err := os.Mkdir(sub, 0700); err != nil {
		t.Fatal(err)
	}
	if got := selectedFolder(sub); got["ok"] != true || got["is_git_repo"] != false || got["basename"] != "nested folder" {
		t.Fatal(got)
	}
	if err := os.WriteFile(filepath.Join(dir, ".git"), []byte("gitdir: elsewhere"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := selectedFolder(sub); got["is_git_repo"] != true {
		t.Fatal(got)
	}
}
