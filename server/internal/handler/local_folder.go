package handler

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/localfolder"
	"github.com/multica-ai/multica/server/internal/middleware"
)

// LocalFolder only returns a path chosen at the host's native prompt. Never
// accept a path or script from the browser, even for a validation request.
func (h *Handler) LocalFolder(w http.ResponseWriter, r *http.Request) {
	p := h.Personal
	_, pat := middleware.PersonalAccessTokenFromContext(r.Context())
	if p == nil || pat || requestUserID(r) != p.UserID || r.Header.Get("Origin") == "" || !p.allowsLogin(r) {
		writeError(w, http.StatusForbidden, "local browser session required")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if runtime.GOOS != "darwin" {
		writeJSON(w, 200, map[string]any{"supported": false})
		return
	}
	id := localfolder.ExistingDaemonID()
	online := false
	if id != "" {
		rows, err := h.Queries.ListAgentRuntimes(r.Context(), parseUUID(p.WorkspaceID))
		if err != nil {
			writeError(w, 500, "cannot read runtimes")
			return
		}
		for _, row := range rows {
			if row.DaemonID.Valid && row.DaemonID.String == id && row.Status == "online" && uuidToString(row.OwnerID) == p.UserID {
				online = true
				break
			}
		}
	}
	if r.URL.Query().Get("pick") != "1" {
		name, _ := os.Hostname()
		writeJSON(w, 200, map[string]any{"supported": true, "daemon_id": id, "device_name": name, "running": online})
		return
	}
	if !online || r.URL.Query().Get("daemon_id") != id {
		writeError(w, 409, "local daemon unavailable")
		return
	}
	select {
	case folderPrompt <- struct{}{}:
		defer func() { <-folderPrompt }()
	default:
		writeError(w, 409, "folder picker already open")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/bin/osascript", "-l", "JavaScript", "-e", folderScript).Output()
	if err != nil {
		writeError(w, 500, "cannot open folder picker")
		return
	}
	writeJSON(w, 200, selectedFolder(strings.TrimSuffix(string(out), "\n")))
}

var folderPrompt = make(chan struct{}, 1)

const folderScript = `ObjC.import('AppKit')
const app = $.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
const panel = $.NSOpenPanel.openPanel
panel.title = 'Multica'
panel.message = 'Multica'
panel.canChooseDirectories = true
panel.canChooseFiles = false
panel.allowsMultipleSelection = false
app.activateIgnoringOtherApps(true)
panel.runModal === $.NSModalResponseOK ? panel.URL.path.js : ''`

func selectedFolder(path string) map[string]any {
	if path == "" {
		return map[string]any{"ok": false, "reason": "cancelled"}
	}
	path = filepath.Clean(path)
	if localfolder.Validate(path) != nil {
		return map[string]any{"ok": false, "reason": "invalid"}
	}
	git := false
	for dir := path; ; dir = filepath.Dir(dir) {
		if entry, err := os.Stat(filepath.Join(dir, ".git")); err == nil && (entry.IsDir() || entry.Mode().IsRegular()) {
			git = true
			break
		}
		if filepath.Dir(dir) == dir {
			break
		}
	}
	return map[string]any{"ok": true, "path": path, "basename": filepath.Base(path), "is_git_repo": git}
}
