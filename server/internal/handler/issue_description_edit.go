package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/fieldlimit"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/textedit"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const issueDescriptionRevisionsKept = 50

// recordIssueDescriptionRevision keeps the description of recent revisions,
// the merge base for a write that started from one of them. The revision
// being replaced is recorded too: an issue's first description, and one
// written by a path that keeps no history, has no row of its own.
func recordIssueDescriptionRevision(ctx context.Context, qtx *db.Queries, prev, issue db.Issue) error {
	for _, rev := range []db.Issue{prev, issue} {
		if err := qtx.InsertIssueDescriptionRevision(ctx, db.InsertIssueDescriptionRevisionParams{
			IssueID: rev.ID, WorkspaceID: rev.WorkspaceID, Revision: rev.DescriptionRevision, Content: rev.Description.String,
		}); err != nil {
			return err
		}
	}
	return qtx.PruneIssueDescriptionRevisions(ctx, db.PruneIssueDescriptionRevisionsParams{
		IssueID: issue.ID, KeepFrom: issue.DescriptionRevision - issueDescriptionRevisionsKept,
	})
}

// descriptionOnlyParams writes `description` and leaves every other field as
// `current` has it.
func descriptionOnlyParams(current db.Issue, description string, sourceTask pgtype.UUID) db.UpdateIssueParams {
	return db.UpdateIssueParams{
		ID:            current.ID,
		SourceTaskID:  sourceTask,
		Description:   pgtype.Text{String: description, Valid: true},
		AssigneeType:  current.AssigneeType,
		AssigneeID:    current.AssigneeID,
		StartDate:     current.StartDate,
		DueDate:       current.DueDate,
		ParentIssueID: current.ParentIssueID,
		ProjectID:     current.ProjectID,
		Stage:         current.Stage,
	}
}

// publishIssueDescriptionUpdated announces a write that changed only the
// description, with the payload UpdateIssue gives the same change.
func (h *Handler) publishIssueDescriptionUpdated(ctx context.Context, prev, issue db.Issue, actorType, actorID string) {
	resp := issueToResponse(issue, h.getIssuePrefix(ctx, issue.WorkspaceID))
	h.fillStatusCategory(ctx, issue.WorkspaceID, projectaccess.Hidden{}, &resp)
	payload := map[string]any{
		"issue":                      resp,
		"assignee_changed":           false,
		"status_changed":             false,
		"priority_changed":           false,
		"project_changed":            false,
		"start_date_changed":         false,
		"due_date_changed":           false,
		"description_changed":        true,
		"title_changed":              false,
		"parent_changed":             false,
		"prev_parent_issue_id":       uuidToPtr(prev.ParentIssueID),
		"prev_title":                 prev.Title,
		"prev_assignee_type":         textToPtr(prev.AssigneeType),
		"prev_assignee_id":           uuidToPtr(prev.AssigneeID),
		"prev_status":                prev.Status,
		"prev_priority":              prev.Priority,
		"prev_start_date":            dateToPtr(prev.StartDate),
		"prev_due_date":              dateToPtr(prev.DueDate),
		"prev_description":           textToPtr(prev.Description),
		"creator_type":               prev.CreatorType,
		"creator_id":                 uuidToString(prev.CreatorID),
		"duplicate_of_issue_id":      liveDuplicateMark(issue.Status, issue.DuplicateOfIssueID),
		"prev_duplicate_of_issue_id": liveDuplicateMark(prev.Status, prev.DuplicateOfIssueID),
	}

	h.publish(protocol.EventIssueUpdated, uuidToString(issue.WorkspaceID), actorType, actorID, payload)
}

// writeIssueForCaller answers with the issue as the caller may see it.
func (h *Handler) writeIssueForCaller(w http.ResponseWriter, r *http.Request, issue db.Issue) {
	resp := issueToResponse(issue, h.getIssuePrefix(r.Context(), issue.WorkspaceID))
	hidden, err := h.hiddenProjects(r, uuidToString(issue.WorkspaceID))
	if err != nil {
		hidden = projectaccess.Hidden{}
	}
	h.fillStatusCategory(r.Context(), issue.WorkspaceID, hidden, &resp)
	writeJSON(w, http.StatusOK, resp)
}

func writeIssueDescriptionEditFailed(w http.ResponseWriter, failure *textedit.EditFailure, revision int64, content string) {
	msg := "old_text was not found in the description"
	switch failure.Reason {
	case "ambiguous":
		msg = "old_text matches more than once; quote more context or set replace_all"
	case "empty":
		msg = "old_text must not be empty"
	}
	writeJSON(w, http.StatusConflict, map[string]any{
		"error":           msg,
		"code":            "issue_description_edit_failed",
		"failure":         failure,
		"actual_revision": revision,
		"content":         content,
	})
}

func writeFieldTooLong(w http.ResponseWriter, err *fieldlimit.TooLongError) {
	body := map[string]any{"error": err.Error(), "code": "field_too_long", "field": err.Field, "max_chars": err.Max}
	if err.Actual > 0 {
		body["actual_chars"] = err.Actual
	}
	writeJSON(w, http.StatusRequestEntityTooLarge, body)
}

// writeIfFieldTooLong writes the response when err is a field over its limit.
func writeIfFieldTooLong(w http.ResponseWriter, err error) bool {
	var tooLong *fieldlimit.TooLongError
	if !errors.As(err, &tooLong) {
		return false
	}
	writeFieldTooLong(w, tooLong)
	return true
}

// applyIssueDescriptionEdits applies edits to a stored description and holds
// the result to the description limit. The byte bound only stops a
// replace_all from building a huge string before it can be measured.
func applyIssueDescriptionEdits(current string, edits []textedit.TextEdit) (string, *textedit.EditFailure, error) {
	content, failure := textedit.ApplyTextEdits(current, edits, len(current)+fieldlimit.IssueDescriptionMaxBytes)
	if failure != nil {
		if failure.Reason == "too_large" {
			return "", nil, &fieldlimit.TooLongError{Field: "description", Max: fieldlimit.IssueDescriptionMaxChars}
		}
		return "", failure, nil
	}
	return content, nil, fieldlimit.CheckIssueDescription(content, current)
}

type EditIssueDescriptionRequest struct {
	Edits []textedit.TextEdit `json:"edits"`
	// ExpectedRevision is the issue revision the caller read. When set, the
	// edits are refused if anything on the issue changed since.
	ExpectedRevision *int64 `json:"expected_revision,omitempty"`
}

// EditIssueDescription applies find-and-replace edits to the description.
// Each edit quotes the text it changes, so it lands wherever that text now is,
// even while others are editing, and fails only when someone changed that
// very text.
func (h *Handler) EditIssueDescription(w http.ResponseWriter, r *http.Request) {
	r = h.withWakeupActor(r)
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var req EditIssueDescriptionRequest
	r.Body = http.MaxBytesReader(w, r.Body, docBodyMaxBytes)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if len(req.Edits) == 0 || len(req.Edits) > docEditsMax {
		writeError(w, http.StatusBadRequest, "edits must contain between 1 and 100 edits")
		return
	}
	for i := range req.Edits {
		req.Edits[i].OldText = sanitizeNullBytes(req.Edits[i].OldText)
		req.Edits[i].NewText = sanitizeNullBytes(req.Edits[i].NewText)
		if !utf8.ValidString(req.Edits[i].OldText) || !utf8.ValidString(req.Edits[i].NewText) {
			writeError(w, http.StatusBadRequest, "edits must be valid UTF-8")
			return
		}
	}
	if req.ExpectedRevision != nil {
		if *req.ExpectedRevision < 1 {
			writeError(w, http.StatusBadRequest, "expected_revision must be a positive integer")
			return
		}
		if issue.Revision != *req.ExpectedRevision {
			writeRevisionConflict(w, "issue", issue.ID, *req.ExpectedRevision, issue.Revision)
			return
		}
	}
	ctx := r.Context()
	workspaceID := uuidToString(issue.WorkspaceID)
	actorType, actorID := h.resolveActor(r, requestUserID(r), workspaceID)
	sourceTask := h.wakeupSourceTaskID(r)

	tx, err := h.beginWakeupWrite(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to edit issue description")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	current, err := qtx.LockIssueForDescriptionUpdate(ctx, db.LockIssueForDescriptionUpdateParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, "issue not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to edit issue description")
		}
		return
	}
	if req.ExpectedRevision != nil && current.Revision != *req.ExpectedRevision {
		writeRevisionConflict(w, "issue", current.ID, *req.ExpectedRevision, current.Revision)
		return
	}
	content, failure, err := applyIssueDescriptionEdits(current.Description.String, req.Edits)
	if failure != nil {
		writeIssueDescriptionEditFailed(w, failure, current.DescriptionRevision, current.Description.String)
		return
	}
	if writeIfFieldTooLong(w, err) {
		return
	}
	if content == current.Description.String {
		h.writeIssueForCaller(w, r, current)
		return
	}
	updated, err := qtx.UpdateIssue(ctx, descriptionOnlyParams(current, content, sourceTask))
	if err == nil {
		err = recordIssueDescriptionRevision(ctx, qtx, current, updated)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		slog.Error("edit issue description failed", append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to edit issue description")
		return
	}

	h.publishIssueDescriptionUpdated(ctx, current, updated, actorType, actorID)
	h.writeIssueForCaller(w, r, updated)
}
