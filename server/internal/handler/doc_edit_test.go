package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/textedit"
)

func docHistory(t *testing.T, docID string) []DocVersionResponse {
	t.Helper()
	var history struct {
		Versions []DocVersionResponse `json:"versions"`
	}
	testutil.Call(t, testHandler.ListDocVersions, withURLParam(newRequest("GET", "/api/docs/versions", nil), "id", docID)).Want(http.StatusOK).JSON(&history)
	return history.Versions
}

func TestEditDocWithRevisionHistory(t *testing.T) {
	doc := createDocForTest(t)
	edit := func(edits ...textedit.TextEdit) *http.Request {
		return withURLParam(newRequest("POST", "/api/docs/"+doc.ID+"/edits", map[string]any{"edits": edits, "message": "fix"}), "id", doc.ID)
	}
	var updated DocWriteResponse
	testutil.Call(t, testHandler.EditDoc, edit(textedit.TextEdit{OldText: "Original", NewText: "Edited"})).Want(http.StatusOK).JSON(&updated)
	if updated.Content != "# First\n\nEdited" || updated.Revision != 2 {
		t.Fatalf("edit not applied: %+v", updated)
	}
	var failed map[string]any
	testutil.Call(t, testHandler.EditDoc, edit(textedit.TextEdit{OldText: "Original", NewText: "x"})).Want(http.StatusConflict).JSON(&failed)
	if failed["code"] != "doc_edit_failed" || failed["content"] != "# First\n\nEdited" {
		t.Fatalf("stale quote must fail with the current text: %v", failed)
	}
	testutil.Call(t, testHandler.EditDoc, edit()).Want(http.StatusBadRequest)
	testutil.Call(t, testHandler.EditDoc, edit(textedit.TextEdit{OldText: "i", NewText: strings.Repeat("x", 1<<20), ReplaceAll: true})).Want(http.StatusRequestEntityTooLarge)

	versions := docHistory(t, doc.ID)
	if len(versions) != 2 || versions[0].Message != "fix" || len(versions[0].Contributors) != 1 || versions[0].Contributors[0].ID != testUserID {
		t.Fatalf("edit must be its own credited version: %+v", versions)
	}
}
