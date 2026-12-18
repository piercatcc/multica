package service

import (
	"context"
	"testing"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestResolveAutopilotNotificationRecipientRejectsFormerMember(t *testing.T) {
	pool := newResolveOriginatorPool(t)
	queries := db.New(pool)
	workspaceID, publisherID, agentID, _ := seedAttributionFixture(t, pool)
	autopilotID, _ := seedRunOnlyAutopilot(t, pool, workspaceID, agentID, publisherID)
	ctx := context.Background()
	autopilot, err := queries.GetAutopilot(ctx, util.MustParseUUID(autopilotID))
	if err != nil {
		t.Fatalf("load autopilot: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`,
		workspaceID, publisherID,
	); err != nil {
		t.Fatalf("remove autopilot creator from workspace: %v", err)
	}

	recipient, ok, err := ResolveAutopilotNotificationRecipient(ctx, queries, autopilot)
	if err != nil {
		t.Fatalf("resolve former member: %v", err)
	}
	if ok {
		t.Fatalf("former member resolved as recipient %+v", recipient)
	}
}
