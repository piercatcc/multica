package handler

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const PersonalEmail = "dev@localhost"

// PersonalInstance is initialized once, before the HTTP listener starts.
// Requests cannot select an account, change its workspace or provision users.
type PersonalInstance struct {
	UserID      string
	WorkspaceID string
	Slug        string
	origins     []string
}

func (h *Handler) InitializePersonal(ctx context.Context, origins []string) error {
	user, err := h.Queries.GetUserByEmail(ctx, PersonalEmail)
	if errors.Is(err, pgx.ErrNoRows) {
		user, err = h.Queries.CreateUser(ctx, db.CreateUserParams{Email: PersonalEmail, Name: "Local"})
		if isUniqueViolation(err) {
			user, err = h.Queries.GetUserByEmail(ctx, PersonalEmail)
		}
	}
	if err != nil {
		return fmt.Errorf("local profile: %w", err)
	}
	if user.DeletedAt.Valid {
		return auth.ErrAccountDeleted
	}
	if err := auth.CheckAccountAccess(ctx, uuidToString(user.ID), user.Email); err != nil {
		return err
	}
	ws, err := h.EnsurePersonalWorkspace(ctx, user.ID)
	if err != nil {
		return err
	}
	h.Personal = &PersonalInstance{UserID: uuidToString(user.ID), WorkspaceID: uuidToString(ws.ID), Slug: ws.Slug, origins: origins}
	return nil
}

func localHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.IsLoopback()
}

func localAuthority(hostport string) bool {
	host, _, err := net.SplitHostPort(hostport)
	if err == nil {
		return localHost(host)
	}
	return localHost(hostport) || hostport == "[::1]"
}

func (p *PersonalInstance) allowsLogin(r *http.Request) bool {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil || !peer.Addr().IsLoopback() || !localAuthority(r.Host) {
		return false
	}
	if r.Header.Get("X-Multica-Local") != "1" || r.Header.Get("Forwarded") != "" {
		return false
	}
	for _, name := range []string{"X-Forwarded-For", "X-Real-IP", "X-Forwarded-Host"} {
		for _, line := range r.Header.Values(name) {
			for _, value := range strings.Split(line, ",") {
				if !localAuthority(strings.TrimSpace(value)) {
					return false
				}
			}
		}
	}
	// A browser must come from this installation's frontend. A native CLI
	// or the Electron main process supplies the explicit header without Origin.
	if len(r.Header.Values("Origin")) == 0 {
		return r.Header.Get("Sec-Fetch-Site") == ""
	}
	if len(r.Header.Values("Origin")) != 1 {
		return false
	}
	origin := r.Header.Get("Origin")
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Host == "" || origin != u.Scheme+"://"+u.Host || !localHost(u.Hostname()) {
		return false
	}
	for _, allowed := range p.origins {
		a, err := url.Parse(allowed)
		if err == nil && a.Scheme == u.Scheme && localHost(a.Hostname()) && u.Port() == a.Port() {
			return true
		}
	}
	return false
}

func (h *Handler) LocalLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.Personal == nil || !h.Personal.allowsLogin(r) || r.Header.Get("Authorization") != "" || r.Header.Get("X-Task-ID") != "" || r.Header.Get("X-Agent-ID") != "" {
		writeError(w, http.StatusForbidden, "local sign-in requires the loopback interface and a trusted client")
		return
	}
	user, err := h.Queries.GetUser(r.Context(), parseUUID(h.Personal.UserID))
	if err != nil || uuidToString(user.ID) != h.Personal.UserID || user.DeletedAt.Valid || auth.CheckAccountAccess(r.Context(), h.Personal.UserID, user.Email) != nil {
		writeError(w, http.StatusForbidden, "local account unavailable")
		return
	}
	member, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{UserID: user.ID, WorkspaceID: parseUUID(h.Personal.WorkspaceID)})
	if err != nil || member.Role != "owner" {
		writeError(w, http.StatusForbidden, "local workspace unavailable")
		return
	}
	token, err := h.issueJWT(user)
	if err != nil || auth.SetAuthCookies(w, token) != nil {
		writeError(w, http.StatusInternalServerError, "could not start local session")
		return
	}
	if h.CFSigner != nil {
		for _, cookie := range h.CFSigner.SignedCookies(time.Now().Add(auth.AuthTokenTTL())) {
			http.SetCookie(w, cookie)
		}
	}
	writeJSON(w, http.StatusOK, LoginResponse{Token: token, User: h.userToResponse(user)})
}

func (h *Handler) PersonalScope(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := h.Personal
		if p == nil {
			next.ServeHTTP(w, r)
			return
		}
		uid := requestUserID(r)
		daemonWS := middleware.DaemonWorkspaceIDFromContext(r.Context())
		if uid != p.UserID && !(uid == "" && daemonWS == p.WorkspaceID) {
			writeError(w, http.StatusUnauthorized, "session does not belong to the local account")
			return
		}
		mismatch := func(value, expected string) bool { return value != "" && value != expected }
		q := r.URL.Query()
		if mismatch(daemonWS, p.WorkspaceID) || mismatch(r.Header.Get("X-Workspace-ID"), p.WorkspaceID) || mismatch(q.Get("workspace_id"), p.WorkspaceID) || mismatch(r.Header.Get("X-Workspace-Slug"), p.Slug) || mismatch(q.Get("workspace_slug"), p.Slug) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		if pat, ok := middleware.PersonalAccessTokenFromContext(r.Context()); ok && mismatch(pat.WorkspaceID, p.WorkspaceID) {
			writeError(w, http.StatusForbidden, "token is scoped to a different workspace")
			return
		}
		for _, prefix := range []string{"/api/workspaces/", "/api/daemon/workspaces/"} {
			if strings.HasPrefix(r.URL.Path, prefix) {
				id, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, prefix), "/")
				if mismatch(id, p.WorkspaceID) {
					writeError(w, http.StatusNotFound, "workspace not found")
					return
				}
			}
		}
		r.Header.Set("X-Workspace-ID", p.WorkspaceID)
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) personalWorkspaceVisible(id pgtype.UUID) bool {
	return h.Personal == nil || uuidToString(id) == h.Personal.WorkspaceID
}
