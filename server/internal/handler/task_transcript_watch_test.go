package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/prometheus/client_golang/prometheus"

	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// The daemon retries a batch under the same keys. The retry must store each
// message once, and the ids must stay UUIDv7 like unkeyed ones (#7220).
func TestReportTaskMessagesRetriedDaemonBatchStoresOnce(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	taskID := seedBatchTask(t, "daemon-retry")
	key := uuid.Must(uuid.NewV7()).String()
	h := *testHandler
	h.Metrics = obsmetrics.NewBusinessMetrics()
	for range 2 {
		req := testutil.JSONRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/messages", map[string]any{
			"messages":          []any{map[string]any{"seq": 1, "type": "text", "content": "once", "idempotency_key": key}},
			"flush_interval_ms": 2000,
		})
		req.Header.Set("X-User-ID", testUserID)
		testutil.Call(t, h.ReportTaskMessages, testutil.WithURLParams(req, "taskId", taskID)).Want(http.StatusOK)
	}
	// Both reports count: the metric measures report rate, not storage.
	if count, sum := batchRowsObservedWithTier(t, h.Metrics, "slow"); count != 2 || sum != 2 {
		t.Fatalf("slow-tier batches: count=%d sum=%v, want two reports of one message", count, sum)
	}
	var ids []string
	rows, err := testPool.Query(context.Background(), `SELECT id::text FROM task_message WHERE task_id = $1`, taskID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(ids) != 1 {
		t.Fatalf("stored %d rows for one keyed message, want 1", len(ids))
	}
	if v := uuid.MustParse(ids[0]).Version(); v != 7 {
		t.Fatalf("keyed message id version = %d, want 7", v)
	}
}

// batchRowsObservedWithTier reads the task message batch histogram for one
// flush tier.
func batchRowsObservedWithTier(t *testing.T, m *obsmetrics.BusinessMetrics, tier string) (uint64, float64) {
	t.Helper()
	registry := prometheus.NewRegistry()
	registry.MustRegister(m.Collectors()...)
	families, err := registry.Gather()
	if err != nil {
		t.Fatalf("gather metrics: %v", err)
	}
	var count uint64
	var sum float64
	for _, family := range families {
		if family.GetName() != "multica_task_message_batch_rows" {
			continue
		}
		for _, metric := range family.Metric {
			for _, label := range metric.Label {
				if label.GetName() == "flush_tier" && label.GetValue() == tier {
					count += metric.GetHistogram().GetSampleCount()
					sum += metric.GetHistogram().GetSampleSum()
				}
			}
		}
	}
	return count, sum
}

func TestTaskMessageID(t *testing.T) {
	taskA := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	taskB := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	key := uuid.Must(uuid.NewV7())

	id := taskMessageID(taskA, key.String())
	if id.Version() != 7 || id.Variant() != uuid.RFC4122 {
		t.Fatalf("id %s for a UUIDv7 key: version %d variant %v, want a v7 RFC 4122 id", id, id.Version(), id.Variant())
	}
	if string(id[:6]) != string(key[:6]) {
		t.Fatalf("id %s does not keep the key's time prefix %s", id, key)
	}
	if again := taskMessageID(taskA, key.String()); again != id {
		t.Fatalf("same task and key derived %s then %s", id, again)
	}
	if other := taskMessageID(taskB, key.String()); other == id {
		t.Fatal("the same key in two tasks derived the same id")
	}
	// Provider event keys keep their existing derivation.
	if got, want := taskMessageID(taskA, "qoder:evt_1"), uuid.NewSHA1(uuid.UUID(taskA.Bytes), []byte("qoder:evt_1")); got != want {
		t.Fatalf("provider key id = %s, want %s", got, want)
	}
}
