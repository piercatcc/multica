package service

import (
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAutopilotConcurrentRetriesShareOneRun(t *testing.T) {
	pool := newResolveOriginatorPool(t)
	workspaceID, publisherID, agentID, _ := seedAttributionFixture(t, pool)
	autopilotID, _ := seedRunOnlyAutopilot(t, pool, workspaceID, agentID, publisherID)
	svc := &AutopilotService{Queries: db.New(pool)}
	params := db.CreateAutopilotRunParams{AutopilotID: util.MustParseUUID(autopilotID), Source: "manual", Status: "running"}
	ctx := t.Context()
	const attempts = 8
	ids := make([]pgtype.UUID, attempts)
	errs := make([]error, attempts)
	var wg sync.WaitGroup
	for i := range attempts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			run, _, err := svc.createAutopilotRun(ctx, "concurrent-run-now", params)
			ids[i], errs[i] = run.ID, err
		}()
	}
	wg.Wait()
	for i := range attempts {
		if errs[i] != nil || ids[i] != ids[0] {
			t.Fatalf("attempt %d = %s, %v; want every attempt to share %s", i, util.UUIDToString(ids[i]), errs[i], util.UUIDToString(ids[0]))
		}
	}
}
