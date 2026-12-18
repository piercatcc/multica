package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/fieldlimit"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/textedit"
)

const docMax = fieldlimit.DocContentMaxChars

func wantDocContentTooLong(t *testing.T, resp *testutil.Response, actual int) {
	t.Helper()
	wantDocTooLong(t, resp, docMax, actual)
}

func wantDocTooLong(t *testing.T, resp *testutil.Response, limit, actual int) {
	t.Helper()
	body := resp.Want(http.StatusRequestEntityTooLarge).Map()
	if body["code"] != "field_too_long" || body["field"] != "content" || body["max_chars"] != float64(limit) {
		t.Fatalf("too-long response = %v", body)
	}
	if actual > 0 && body["actual_chars"] != float64(actual) {
		t.Fatalf("actual_chars = %v, want %d", body["actual_chars"], actual)
	}
}

func patchDoc(t *testing.T, id string, body map[string]any) *testutil.Response {
	t.Helper()
	return testutil.Call(t, testHandler.UpdateDoc, withURLParam(newRequest("PATCH", "/api/docs/"+id, body), "id", id))
}

func editDoc(t *testing.T, id string, edits ...textedit.TextEdit) *testutil.Response {
	t.Helper()
	return testutil.Call(t, testHandler.EditDoc, withURLParam(newRequest("POST", "/api/docs/"+id+"/edits", map[string]any{"edits": edits}), "id", id))
}

func docRevision(t *testing.T, id string) int64 {
	t.Helper()
	var doc DocResponse
	testutil.Call(t, testHandler.GetDoc, withURLParam(newRequest("GET", "/api/docs/"+id, nil), "id", id)).Want(http.StatusOK).JSON(&doc)
	return doc.Revision
}

func TestDocContentLimit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	create := func(content string) *testutil.Response {
		return testutil.Call(t, testHandler.CreateDoc, newRequest("POST", "/api/docs", map[string]any{"title": "Long", "content": content}))
	}
	wantDocContentTooLong(t, create(strings.Repeat("界", docMax+1)), docMax+1)

	doc := createDocForTest(t)
	wantDocContentTooLong(t, patchDoc(t, doc.ID, map[string]any{"base_revision": 1, "content": strings.Repeat("x", docMax+1)}), docMax+1)
	// Counted in characters: CJK text at the limit is 768 KiB and still fits.
	patchDoc(t, doc.ID, map[string]any{"base_revision": 1, "content": "Status: draft " + strings.Repeat("界", docMax-14)}).Want(http.StatusOK)

	wantDocContentTooLong(t, editDoc(t, doc.ID, textedit.TextEdit{OldText: "draft", NewText: "ready!"}), docMax+1)
	// A replace_all that would build a huge string is refused before it does.
	wantDocContentTooLong(t, editDoc(t, doc.ID, textedit.TextEdit{OldText: "界", NewText: strings.Repeat("x", 64), ReplaceAll: true}), 0)
	editDoc(t, doc.ID, textedit.TextEdit{OldText: "draft", NewText: "ready"}).Want(http.StatusOK)

	// Restoring a version over the limit would make the doc longer.
	dbfx.Exec(t, `UPDATE doc_version SET content = $1 WHERE doc_id = $2 AND number = 1`, strings.Repeat("v", docMax+1), doc.ID)
	wantDocContentTooLong(t, patchDoc(t, doc.ID, map[string]any{"base_revision": docRevision(t, doc.ID), "action": "restore", "action_ref": 1}), docMax+1)

}

func TestOversizedDocFromBeforeTheLimitCanBeShortened(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	doc := createDocForTest(t)
	stored := "MARK" + strings.Repeat("a", docMax+96)
	dbfx.Exec(t, `UPDATE doc SET content = $1 WHERE id = $2`, stored, doc.ID)

	testutil.Call(t, testHandler.GetDoc, withURLParam(newRequest("GET", "/api/docs/"+doc.ID+"", nil), "id", doc.ID)).Want(http.StatusOK)

	wantDocContentTooLong(t, patchDoc(t, doc.ID, map[string]any{"base_revision": 1, "content": stored + "b"}), docMax+101)
	var updated DocWriteResponse
	patchDoc(t, doc.ID, map[string]any{"base_revision": 1, "content": "MARK" + strings.Repeat("a", docMax+46)}).Want(http.StatusOK).JSON(&updated)
	if updated.Revision != 2 {
		t.Fatalf("a shorter write must land directly: revision %d", updated.Revision)
	}
	// Written directly, so a stale base is refused instead of merged.
	testutil.Call(t, testHandler.UpdateDoc, withURLParam(newRequest("PATCH", "/api/docs/"+doc.ID, map[string]any{"base_revision": 1, "content": "MARK"}), "id", doc.ID)).Want(http.StatusConflict)

	wantDocContentTooLong(t, editDoc(t, doc.ID, textedit.TextEdit{OldText: "MARK", NewText: "MARKX"}), docMax+51)
	editDoc(t, doc.ID, textedit.TextEdit{OldText: "MARK", NewText: "M"}).Want(http.StatusOK)
	patchDoc(t, doc.ID, map[string]any{"base_revision": docRevision(t, doc.ID), "content": "M" + strings.Repeat("a", docMax-1)}).Want(http.StatusOK)
	editDoc(t, doc.ID, textedit.TextEdit{OldText: "M", NewText: "Z"}).Want(http.StatusOK)
}

func TestDocWriteBasedOnARevisionOverTheLimitIsAConflict(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	doc := createDocForTest(t)
	patchDoc(t, doc.ID, map[string]any{"base_revision": 1, "content": "# First\n\nCut down"}).Want(http.StatusOK)
	dbfx.Exec(t, `UPDATE doc_revision SET content = $1 WHERE doc_id = $2 AND revision = 1`, strings.Repeat("<p>x</p>", docMax/8+1), doc.ID)

	body := patchDoc(t, doc.ID, map[string]any{"base_revision": 1, "content": "# First\n\nMine"}).Want(http.StatusConflict).Map()
	if body["code"] != "revision_conflict" || body["actual_revision"] != float64(2) {
		t.Fatalf("conflict response = %v", body)
	}
}

// A doc from before the limit may be rewritten at the same length, even when
// the new characters take more bytes.
func TestOversizedDocKeepsItsLengthInWiderCharacters(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	doc := createDocForTest(t)
	const stored = 300_000
	dbfx.Exec(t, `UPDATE doc SET content = $1 WHERE id = $2`, strings.Repeat("a", stored), doc.ID)
	var updated DocWriteResponse
	editDoc(t, doc.ID, textedit.TextEdit{OldText: "a", NewText: "🙂", ReplaceAll: true}).Want(http.StatusOK).JSON(&updated)
	if updated.Content != strings.Repeat("🙂", stored) {
		t.Fatalf("same-length rewrite not applied: %d bytes", len(updated.Content))
	}
	// Growing it by one character is still refused.

	wantDocContentTooLong(t, patchDoc(t, doc.ID, map[string]any{"base_revision": updated.Revision, "content": updated.Content + "🙂"}), stored+1)
}
