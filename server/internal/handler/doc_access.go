package handler

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	docVisibilityWorkspace = "workspace"
	docVisibilityPrivate   = "private"

	docScopeAll       = "all"
	docScopeWorkspace = "workspace"
	docScopePrivate   = "private"
)

func validDocVisibility(v string) bool {
	return v == docVisibilityWorkspace || v == docVisibilityPrivate
}

// parseDocScope reads the optional ?scope= parameter for list and search.
// Human callers default to "all" (workspace + own private docs). Agent task
// runs default to "workspace" so an agent working on a public issue does not
// accidentally pull private drafts into a shared thread; they opt in with
// --scope private or --scope all when acting for the user.
func parseDocScope(r *http.Request) (string, bool) {
	scope := r.URL.Query().Get("scope")
	if scope == "" {
		if isTaskTokenRequest(r) {
			return docScopeWorkspace, true
		}
		return docScopeAll, true
	}
	switch scope {
	case docScopeAll, docScopeWorkspace, docScopePrivate:
		return scope, true
	default:
		return "", false
	}
}

// docViewerID returns the user whose private docs the request may access.
// Doc routes run under PreferTrigger, so a human caller or a run triggered by
// that person with their own (or unowned) agent resolves to that person; any
// other agent run gets an invalid UUID and sees workspace docs only.
func (h *Handler) docViewerID(r *http.Request) pgtype.UUID {
	viewer := h.privateViewerID(r)
	if viewer == "" {
		return pgtype.UUID{}
	}
	return parseUUIDOrInvalid(viewer)
}

// defaultCreateDocVisibility returns the default (visibility, ownerID) when a
// create request specifies neither a destination folder nor an explicit
// visibility. Human callers and team-scoped runs default to "workspace"; agent
// runs originating from a private context (a 1-on-1 chat session or a private
// doc discussion owned by viewer) default to "private" so casual doc creation
// from private conversations cannot accidentally publish to the whole team.
func (h *Handler) defaultCreateDocVisibility(ctx context.Context, q *db.Queries, r *http.Request, wsUUID, viewer pgtype.UUID) (string, pgtype.UUID) {
	if !isTaskTokenRequest(r) || !viewer.Valid {
		return docVisibilityWorkspace, pgtype.UUID{}
	}
	taskID, err := util.ParseUUID(r.Header.Get("X-Task-ID"))
	if err != nil {
		return docVisibilityWorkspace, pgtype.UUID{}
	}
	task, err := q.GetAgentTask(ctx, taskID)
	if err != nil {
		return docVisibilityWorkspace, pgtype.UUID{}
	}
	if task.ChatSessionID.Valid {
		return docVisibilityPrivate, viewer
	}
	if task.DocID.Valid {
		doc, err := q.GetDoc(ctx, db.GetDocParams{ID: task.DocID, WorkspaceID: wsUUID})
		if err == nil && doc.Visibility == docVisibilityPrivate && doc.OwnerID.Valid && doc.OwnerID == viewer {
			return docVisibilityPrivate, viewer
		}
	}
	return docVisibilityWorkspace, pgtype.UUID{}
}

func canAccessDoc(visibility string, ownerID, viewerID pgtype.UUID) bool {
	if visibility != docVisibilityPrivate {
		return true
	}
	return viewerID.Valid && ownerID.Valid && ownerID == viewerID
}

// publishDocEvent publishes a doc or folder event, routing private items
// strictly to their owner's workspace-member scope so private metadata never
// enters workspace fanout.
func (h *Handler) publishDocEvent(eventType, workspaceID, actorType, actorID, visibility string, ownerID pgtype.UUID, payload any) {
	e := events.Event{
		Type:        eventType,
		WorkspaceID: workspaceID,
		ActorType:   actorType,
		ActorID:     actorID,
		Payload:     payload,
	}
	if visibility == docVisibilityPrivate {
		if !ownerID.Valid {
			slog.Warn("doc event: dropping private event without owner", "event_type", eventType, "workspace_id", workspaceID)
			return
		}
		e.MemberPrivateUserID = uuidToString(ownerID)
	}
	h.Bus.Publish(e)
}

// redactHiddenDocTasks replaces every run tied to a private doc the viewer
// does not own (or a deleted doc the viewer did not originate) with
// restrictedTaskResponse, keeping agent workload counts accurate without
// exposing doc_id, result, or error to other workspace members.
func (h *Handler) redactHiddenDocTasks(ctx context.Context, workspaceID pgtype.UUID, viewerID string, tasks []db.AgentTaskQueue, resp []AgentTaskResponse) error {
	seen := make(map[pgtype.UUID]bool)
	var docIDs []pgtype.UUID
	for _, t := range tasks {
		if t.DocID.Valid && !seen[t.DocID] {
			seen[t.DocID] = true
			docIDs = append(docIDs, t.DocID)
		}
	}
	if len(docIDs) == 0 {
		return nil
	}
	rows, err := h.Queries.ListDocVisibilityByIDs(ctx, db.ListDocVisibilityByIDsParams{
		WorkspaceID: workspaceID,
		Ids:         docIDs,
	})
	if err != nil {
		return err
	}
	byID := make(map[pgtype.UUID]db.ListDocVisibilityByIDsRow, len(rows))
	for _, row := range rows {
		byID[row.ID] = row
	}
	for i, t := range tasks {
		if !t.DocID.Valid {
			continue
		}
		row, ok := byID[t.DocID]
		if !ok {
			if viewerID != "" && t.OriginatorUserID.Valid && uuidToString(t.OriginatorUserID) == viewerID {
				continue
			}
			resp[i] = restrictedTaskResponse(resp[i])
			continue
		}
		if row.Visibility == docVisibilityPrivate {
			if viewerID != "" && row.OwnerID.Valid && uuidToString(row.OwnerID) == viewerID {
				continue
			}
			resp[i] = restrictedTaskResponse(resp[i])
		}
	}
	return nil
}
