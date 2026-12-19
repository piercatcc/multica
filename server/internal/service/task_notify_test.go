package service

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestTaskClaimableWaitSecondsExcludesDeferredDelay(t *testing.T) {
	createdAt := time.Unix(1_000, 0)
	fireAt := createdAt.Add(10 * time.Minute)
	dispatchedAt := fireAt.Add(3 * time.Second)
	task := db.AgentTaskQueue{
		CreatedAt:    pgtype.Timestamptz{Time: createdAt, Valid: true},
		FireAt:       pgtype.Timestamptz{Time: fireAt, Valid: true},
		DispatchedAt: pgtype.Timestamptz{Time: dispatchedAt, Valid: true},
	}

	if got := taskClaimableWaitSeconds(task); got != 3 {
		t.Fatalf("taskClaimableWaitSeconds() = %v, want 3", got)
	}
	task.FireAt = pgtype.Timestamptz{}
	if got := taskClaimableWaitSeconds(task); got != 603 {
		t.Fatalf("immediate task claimable wait = %v, want 603", got)
	}
}

// stubWakeup records every call so the test can assert that notify
// reaches the daemon hub and carries the right runtime / task IDs.
type stubWakeup struct {
	calls []struct{ runtimeID, taskID string }
}

func (s *stubWakeup) NotifyTaskAvailable(runtimeID, taskID string) {
	s.calls = append(s.calls, struct{ runtimeID, taskID string }{runtimeID, taskID})
}

func TestNotifyTasksFinished_CoalescesByRuntime(t *testing.T) {
	wakeup := &stubWakeup{}
	svc := &TaskService{Wakeup: wakeup}
	runtimeA := testUUID(12)
	runtimeB := testUUID(13)

	svc.notifyTasksFinished([]db.AgentTaskQueue{
		{ID: testUUID(14), RuntimeID: runtimeA},
		{ID: testUUID(15), RuntimeID: runtimeA},
		{ID: testUUID(16), RuntimeID: runtimeB},
		{ID: testUUID(17)}, // Invalid runtime is ignored.
	})

	if got := len(wakeup.calls); got != 2 {
		t.Fatalf("expected one wakeup per runtime, got %d", got)
	}
	if wakeup.calls[0].runtimeID != util.UUIDToString(runtimeA) || wakeup.calls[1].runtimeID != util.UUIDToString(runtimeB) {
		t.Fatalf("unexpected runtime wakeups: %#v", wakeup.calls)
	}
	for _, call := range wakeup.calls {
		if call.taskID != "" {
			t.Fatalf("terminal wakeup must omit completed task id, got %q", call.taskID)
		}
	}
}
