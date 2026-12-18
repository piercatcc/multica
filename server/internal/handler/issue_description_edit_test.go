package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/textedit"
)

func getIssueForTest(t *testing.T, id string) IssueResponse {
	t.Helper()
	var issue IssueResponse
	testutil.Call(t, testHandler.GetIssue, withURLParam(newRequest("GET", "/api/issues/"+id, nil), "id", id)).Want(http.StatusOK).JSON(&issue)
	return issue
}

func putIssueForTest(t *testing.T, id string, body map[string]any) *testutil.Response {
	t.Helper()
	return testutil.Call(t, testHandler.UpdateIssue, withURLParam(newRequest("PUT", "/api/issues/"+id, body), "id", id))
}

func TestUpdateIssueDescriptionBaseRevisionWithoutLiveEditing(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	id := dbfx.Issue(t, "base revision", testutil.Cols{"description": "Alpha"})
	start := getIssueForTest(t, id)
	base := *start.DescriptionRevision

	var updated IssueResponse
	putIssueForTest(t, id, map[string]any{"description": "Beta", "description_base_revision": base}).Want(http.StatusOK).JSON(&updated)
	if *updated.DescriptionRevision != base+1 {
		t.Fatalf("description_revision = %d, want %d", *updated.DescriptionRevision, base+1)
	}
	var conflict map[string]any
	putIssueForTest(t, id, map[string]any{"description": "Gamma", "description_base_revision": base}).Want(http.StatusConflict).JSON(&conflict)
	if conflict["code"] != "revision_conflict" || conflict["resource_type"] != "issue_description" {
		t.Fatalf("stale base without live editing must be refused: %v", conflict)
	}
	// Clients that never send a base keep today's whole replacement.
	putIssueForTest(t, id, map[string]any{"description": "Delta"}).Want(http.StatusOK)
}

// An update that changes the description and other fields commits as one
// transaction, so a field refused there cannot leave the description changed.

func TestUpdateIssueDescriptionWithOtherFieldsIsOneTransaction(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	id := dbfx.Issue(t, "mixed", testutil.Cols{"description": "Base"})

	// An older client renames the issue from a title someone has since
	// changed: the title conflicts, and the description must stay as it was.
	putIssueForTest(t, id, map[string]any{"title": "Renamed elsewhere"}).Want(http.StatusOK)

	putIssueForTest(t, id, map[string]any{
		"title": "Mine", "title_base": "mixed", "description": "Mine", "description_base": "Base",
	}).Want(http.StatusConflict)
	if current := getIssueForTest(t, id); current.Description == nil || *current.Description != "Base" || current.Title != "Renamed elsewhere" {
		t.Fatalf("a refused update must change nothing: %+v", current)
	}

	var updated IssueResponse
	putIssueForTest(t, id, map[string]any{"description": "Second", "status": "in_progress"}).Want(http.StatusOK).JSON(&updated)
	if updated.Description == nil || *updated.Description != "Second" || updated.Status != "in_progress" {
		t.Fatalf("description and status must both land: %+v", updated)
	}

}

func TestEditIssueDescriptionChecksExpectedRevision(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	id := dbfx.Issue(t, "edits with a revision", testutil.Cols{"description": "Status: draft"})
	edit := func(expected int64, oldText, newText string) *http.Request {
		return withURLParam(newRequest("POST", "/api/issues/"+id+"/description/edits", map[string]any{
			"expected_revision": expected,
			"edits":             []textedit.TextEdit{{OldText: oldText, NewText: newText}},
		}), "id", id)
	}
	var loaded, updated IssueResponse
	testutil.Call(t, testHandler.GetIssue, withURLParam(newRequest("GET", "/api/issues/"+id, nil), "id", id)).Want(http.StatusOK).JSON(&loaded)
	testutil.Call(t, testHandler.EditIssueDescription, edit(loaded.Revision, "draft", "ready")).Want(http.StatusOK).JSON(&updated)
	if updated.Description == nil || *updated.Description != "Status: ready" {
		t.Fatalf("edit at the current revision not applied: %+v", updated)
	}
	var conflict map[string]any
	testutil.Call(t, testHandler.EditIssueDescription, edit(loaded.Revision, "ready", "stale")).Want(http.StatusConflict).JSON(&conflict)
	if conflict["code"] != "revision_conflict" {
		t.Fatalf("stale revision must be refused: %v", conflict)
	}
	testutil.Call(t, testHandler.GetIssue, withURLParam(newRequest("GET", "/api/issues/"+id, nil), "id", id)).Want(http.StatusOK).JSON(&loaded)
	if loaded.Description == nil || *loaded.Description != "Status: ready" {
		t.Fatalf("a refused edit changed the description: %+v", loaded)
	}
	testutil.Call(t, testHandler.EditIssueDescription, edit(0, "ready", "x")).Want(http.StatusBadRequest)
}

// With live editing on, edits pinned to expected_revision skip the live
// session: the revision is checked and the edits written under the row lock,
// and an open session takes the result afterwards.

func TestEditIssueDescriptionWithoutLiveEditing(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	id := dbfx.Issue(t, "edits", testutil.Cols{"description": "Status: draft\n\nNotes"})
	edit := func(edits ...textedit.TextEdit) *http.Request {
		return withURLParam(newRequest("POST", "/api/issues/"+id+"/description/edits", map[string]any{"edits": edits}), "id", id)
	}
	var updated IssueResponse
	testutil.Call(t, testHandler.EditIssueDescription, edit(textedit.TextEdit{OldText: "draft", NewText: "ready"})).Want(http.StatusOK).JSON(&updated)
	if updated.Description == nil || *updated.Description != "Status: ready\n\nNotes" {
		t.Fatalf("edit not applied: %+v", updated)
	}
	var failed map[string]any
	testutil.Call(t, testHandler.EditIssueDescription, edit(textedit.TextEdit{OldText: "draft", NewText: "x"})).Want(http.StatusConflict).JSON(&failed)
	if failed["code"] != "issue_description_edit_failed" || failed["content"] != "Status: ready\n\nNotes" {
		t.Fatalf("stale quote must fail with the current text: %v", failed)
	}
	testutil.Call(t, testHandler.EditIssueDescription, edit()).Want(http.StatusBadRequest)
	testutil.Call(t, testHandler.EditIssueDescription, edit(textedit.TextEdit{OldText: "e", NewText: strings.Repeat("x", 1<<20), ReplaceAll: true})).Want(http.StatusRequestEntityTooLarge)
}
