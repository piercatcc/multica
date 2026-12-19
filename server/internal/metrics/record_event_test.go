package metrics_test

import (
	"testing"

	"github.com/multica-ai/multica/server/internal/metrics"
)

func TestBusinessEventCounters(t *testing.T) {
	m := metrics.NewBusinessMetrics()

	before := metrics.SumAllCounters(m)
	m.RecordRuntimeOffline("local", "claude")

	if metrics.SumAllCounters(m) <= before {
		t.Fatalf("runtime_offline did not increment a Prometheus counter")
	}

	before = metrics.SumAllCounters(m)
	m.RecordWorkspaceCreated("manual")

	if metrics.SumAllCounters(m) <= before {
		t.Fatalf("workspace_created did not increment a Prometheus counter")
	}
}
