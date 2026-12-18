package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/featureflags"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type AppConnectInitResponse struct {
	RedirectURL string `json:"redirect_url"`
}

func (h *Handler) connectedAppsEnabled(ctx context.Context) bool {
	return featureflags.ConnectedAppsEnabled(ctx, h.FeatureFlags)
}

// AppImpactAgent is one agent that acts through a personal account.
type AppImpactAgent struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	WorkspaceID   string `json:"workspace_id"`
	WorkspaceName string `json:"workspace_name"`
	// Running is true while a run the caller started on the agent is active.
	Running bool `json:"running"`
}

// GetAppConnectionImpact (GET
// /api/apps/personal/connections/{id}/impact) is what disconnecting
// one of the caller's personal accounts would stop: the agents in the
// account's workspace (every workspace, for an account made before accounts
// belonged to one) that act through it when the caller runs them.
func (h *Handler) GetAppConnectionImpact(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	connUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "connection id")
	if !ok {
		return
	}
	ctx := r.Context()
	var slug string
	var workspaceID pgtype.UUID
	if remote, rerr := h.remotePersonalConnection(ctx, connUUID, userUUID); rerr == nil {
		// Personal remote app accounts are disconnected through this API too.
		slug, workspaceID = remote.AppSlug, remote.WorkspaceID
	} else if larkConn, lerr := h.larkPersonalConnection(ctx, connUUID, userUUID); lerr == nil {
		// Personal native Lark CLI app accounts share the same disconnect flow.
		slug, workspaceID = larkConn.AppSlug, larkConn.WorkspaceID
	} else {
		writeError(w, http.StatusNotFound, "app connection not found")
		return
	}
	rows, err := h.Queries.ListPersonalAppAgentsForUser(ctx, db.ListPersonalAppAgentsForUserParams{
		UserID: userUUID, ToolkitSlug: slug,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list agents")
		return
	}
	agents := make([]AppImpactAgent, 0, len(rows))
	ids := make([]pgtype.UUID, 0, len(rows))
	for _, row := range rows {
		if workspaceID.Valid && row.WorkspaceID != workspaceID {
			continue
		}
		if !h.CanActFor(ctx, row.WorkspaceID, row.ID, userUUID) {
			continue
		}
		ids = append(ids, row.ID)
		agents = append(agents, AppImpactAgent{
			ID: uuidToString(row.ID), Name: row.Name,
			WorkspaceID: uuidToString(row.WorkspaceID), WorkspaceName: row.WorkspaceName,
		})
	}
	if len(ids) > 0 {
		running, err := h.Queries.ListAgentsWithActiveTasksForOriginator(ctx, db.ListAgentsWithActiveTasksForOriginatorParams{
			AgentIds: ids, OriginatorUserID: userUUID,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list active runs")
			return
		}
		active := make(map[string]bool, len(running))
		for _, id := range running {
			active[uuidToString(id)] = true
		}
		for i := range agents {
			agents[i].Running = active[agents[i].ID]
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"agents": agents})
}

func (h *Handler) remotePersonalConnection(ctx context.Context, id, userID pgtype.UUID) (db.RemoteAppConnection, error) {
	if h.ConnectedApps == nil {
		return db.RemoteAppConnection{}, pgx.ErrNoRows
	}
	return h.Queries.GetRemoteAppConnectionForOwner(ctx, db.GetRemoteAppConnectionForOwnerParams{
		ID: id, Scope: connectedapps.ScopePersonal, OwnerID: userID,
	})
}

// DeleteAppConnection (DELETE /api/apps/personal/connections/{id})
// disconnects a connection the caller owns. Idempotent at the service layer;
// a connection that does not belong to the caller is a 404.
func (h *Handler) DeleteAppConnection(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	connUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "connection id")
	if !ok {
		return
	}
	_, err := h.ConnectedApps.DisconnectRemote(r.Context(), connUUID, connectedapps.ScopePersonal, userUUID)
	if errors.Is(err, connectedapps.ErrConnectionNotFound) {
		// Personal native Lark CLI app accounts are removed here too.
		_, err = h.ConnectedApps.DisconnectLark(r.Context(), connUUID, connectedapps.ScopePersonal, userUUID)
	}
	if err != nil {
		if errors.Is(err, connectedapps.ErrConnectionNotFound) {
			writeError(w, http.StatusNotFound, "app connection not found")
			return
		}
		writeError(w, http.StatusBadGateway, "failed to disconnect app connection")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
