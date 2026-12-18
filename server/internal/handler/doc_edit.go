package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/fieldlimit"
	"github.com/multica-ai/multica/server/internal/textedit"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	docEditsMax = 100

	docRevisionsKept = 50
)

// DocContributor is someone whose edits a version carries.
type DocContributor struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

func docContributorsJSON(contributors []DocContributor) []byte {
	if len(contributors) == 0 {
		return []byte("[]")
	}
	raw, _ := json.Marshal(contributors)
	return raw
}

func parseDocContributors(raw []byte) []DocContributor {
	contributors := []DocContributor{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &contributors)
	}
	return contributors
}

// docWrite is one change to a doc's title or content, committed by
// commitDocWrite inside the caller's transaction.
type docWrite struct {
	title, content     string
	actorType, actorID string
	contributors       []DocContributor
	message, action    string
	actionRef          *int32
	taskID, issueID    pgtype.UUID
}

func commitDocWrite(ctx context.Context, qtx *db.Queries, doc db.Doc, wr docWrite) (db.Doc, int32, error) {
	if len(wr.contributors) == 0 {
		wr.contributors = []DocContributor{{Type: wr.actorType, ID: wr.actorID}}
	}
	merged := false
	if wr.action == "edit" && wr.message == "" {

		rows, err := qtx.MergeDocEditIntoVersion(ctx, db.MergeDocEditIntoVersionParams{
			Title: wr.title, Content: wr.content, DocID: doc.ID, Number: doc.VersionCount,
			AuthorType: wr.actorType, AuthorID: parseUUID(wr.actorID), TaskID: wr.taskID,
		})

		if err != nil {
			return db.Doc{}, 0, err
		}
		merged = rows == 1
	}
	number := doc.VersionCount
	if !merged {
		number++
		var actionRef pgtype.Int4
		if wr.action == "restore" && wr.actionRef != nil {
			actionRef = pgtype.Int4{Int32: *wr.actionRef, Valid: true}
		}
		if _, err := qtx.InsertDocVersion(ctx, db.InsertDocVersionParams{
			DocID: doc.ID, WorkspaceID: doc.WorkspaceID, Number: number, Title: wr.title, Content: wr.content,
			AuthorType: wr.actorType, AuthorID: parseUUID(wr.actorID), Message: wr.message,
			Action: wr.action, ActionRef: actionRef, TaskID: wr.taskID, IssueID: wr.issueID,
			Contributors: docContributorsJSON(wr.contributors),
		}); err != nil {
			return db.Doc{}, 0, err
		}
	}
	updated, err := qtx.UpdateDocContent(ctx, db.UpdateDocContentParams{
		Title: wr.title, Content: wr.content, VersionCount: number,
		UpdatedByType: wr.actorType, UpdatedByID: parseUUID(wr.actorID),
		ID: doc.ID, WorkspaceID: doc.WorkspaceID,
	})
	if err != nil {
		return db.Doc{}, 0, err
	}
	if err := recordDocRevision(ctx, qtx, updated); err != nil {
		return db.Doc{}, 0, err
	}
	return updated, number, nil
}

// recordDocRevision keeps the content of recent revisions, the merge base for
// a write that started from one of them.
func recordDocRevision(ctx context.Context, qtx *db.Queries, doc db.Doc) error {
	if err := qtx.InsertDocRevision(ctx, db.InsertDocRevisionParams{DocID: doc.ID, Revision: doc.Revision, Content: doc.Content}); err != nil {
		return err
	}
	return qtx.PruneDocRevisions(ctx, db.PruneDocRevisionsParams{DocID: doc.ID, KeepFrom: doc.Revision - docRevisionsKept})
}

type DocWriteResponse struct {
	DocResponse
	// Merged is true when the write was based on an older revision and was
	// merged with the changes made since.
	Merged bool `json:"merged"`
}

func writeDocEditFailed(w http.ResponseWriter, failure *textedit.EditFailure, revision int64, content string) {
	msg := "old_text was not found in the doc"
	switch failure.Reason {
	case "ambiguous":
		msg = "old_text matches more than once; quote more context or set replace_all"
	case "empty":
		msg = "old_text must not be empty"
	}
	writeJSON(w, http.StatusConflict, map[string]any{
		"error":           msg,
		"code":            "doc_edit_failed",
		"failure":         failure,
		"actual_revision": revision,
		"content":         content,
	})
}

func applyDocEdits(current string, edits []textedit.TextEdit) (string, *textedit.EditFailure, error) {
	content, failure := textedit.ApplyTextEdits(current, edits, fieldlimit.DocEditMaxBytes(current))
	if failure != nil {
		if failure.Reason == "too_large" {
			return "", nil, &fieldlimit.TooLongError{Field: "content", Max: fieldlimit.DocContentMaxChars}
		}
		return "", failure, nil
	}
	return content, nil, fieldlimit.CheckDocContent(content, current)
}

type EditDocRequest struct {
	Edits   []textedit.TextEdit `json:"edits"`
	Message string              `json:"message"`
}

// EditDoc applies find-and-replace edits. Each edit quotes the text it
// changes, so it lands wherever that text now is, even while others are
// editing, and fails only when someone changed that very text.
func (h *Handler) EditDoc(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	docUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "doc id")
	if !ok {
		return
	}
	var req EditDocRequest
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
	req.Message = sanitizeNullBytes(req.Message)
	if !validateDocMessage(w, req.Message) {
		return
	}
	actorType, actorID := h.resolveActor(r, userID, workspaceID)
	taskID, issueID := h.docTaskContext(r, actorType)

	ctx := r.Context()

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to edit doc")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	doc, err := qtx.GetDocForUpdate(ctx, db.GetDocForUpdateParams{ID: docUUID, WorkspaceID: wsUUID})
	if err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, "doc not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to edit doc")
		}
		return
	}
	if !canAccessDoc(doc.Visibility, doc.OwnerID, h.docViewerID(r)) {
		writeError(w, http.StatusNotFound, "doc not found")
		return
	}
	content, failure, err := applyDocEdits(doc.Content, req.Edits)
	if failure != nil {
		writeDocEditFailed(w, failure, doc.Revision, doc.Content)
		return
	}
	if writeIfFieldTooLong(w, err) || !validateDocContent(w, content) {
		return
	}
	if content == doc.Content {
		writeJSON(w, http.StatusOK, DocWriteResponse{DocResponse: DocResponse{DocSummaryResponse: docToSummary(doc), Content: doc.Content}})
		return
	}
	updated, number, err := commitDocWrite(ctx, qtx, doc, docWrite{
		title: doc.Title, content: content, actorType: actorType, actorID: actorID,
		message: req.Message, action: "edit", taskID: taskID, issueID: issueID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to edit doc")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to edit doc")
		return
	}
	h.publishDocEvent(protocol.EventDocUpdated, workspaceID, actorType, actorID, updated.Visibility, updated.OwnerID, map[string]any{
		"doc": docToSummary(updated), "version": number,
	})
	writeJSON(w, http.StatusOK, DocWriteResponse{DocResponse: DocResponse{DocSummaryResponse: docToSummary(updated), Content: updated.Content}})
}
