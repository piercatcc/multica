package handler

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// useCloudURL sets the shared handler's configured Cloud URL, which is what
// makes it a Cloud deployment for guests.
func useCloudURL(t *testing.T, url string) {
	t.Helper()
	prior := testHandler.cfg.CloudURL
	testHandler.cfg.CloudURL = url
	t.Cleanup(func() { testHandler.cfg.CloudURL = prior })
}

func TestGuestSeesOnlyItsOwnAttachmentsOutsideIssues(t *testing.T) {
	f := newGuestFixture(t)
	attachment := func(uploader string) string {
		return dbfx.Insert(t, "attachment", testutil.Cols{
			"workspace_id": testWorkspaceID, "uploader_type": "member", "uploader_id": uploader,
			"filename": "note.png", "url": "https://example.test/" + uuid.NewString() + ".png",
			"content_type": "image/png", "size_bytes": 1,
		})
	}
	others := attachment(testUserID)
	own := attachment(f.guest)

	for _, tc := range []struct {
		name, id string
		want     int
	}{
		{"someone else's", others, http.StatusNotFound},
		{"its own", own, http.StatusOK},
	} {
		rec := guestRequest(t, testHandler.GetAttachmentByID, f.guest, http.MethodGet, "/api/attachments/"+tc.id, nil, "id", tc.id)
		if rec.Code != tc.want {
			t.Errorf("guest GET %s attachment = %d, want %d", tc.name, rec.Code, tc.want)
		}
	}
	member := createPlainMember(t, f.marker+"-reader@multica.test")
	rec := guestRequest(t, testHandler.GetAttachmentByID, member, http.MethodGet, "/api/attachments/"+others, nil, "id", others)
	if rec.Code != http.StatusOK {
		t.Errorf("member GET attachment = %d, want 200", rec.Code)
	}
}

func guestsConfigFlag(t *testing.T) (bool, bool) {
	t.Helper()
	var config struct {
		FeatureFlags map[string]bool `json:"feature_flags"`
	}
	testutil.Call(t, testHandler.GetConfig, newRequest(http.MethodGet, "/api/config", nil)).Want(http.StatusOK).JSON(&config)
	on, ok := config.FeatureFlags[WorkspaceGuestsConfigKey]
	return on, ok
}
func TestGuestsNotAdvertised(t *testing.T) {
	if _, ok := guestsConfigFlag(t); ok {
		t.Fatal("guest access is not available")
	}
}
