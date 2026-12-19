package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
)

// runtimeReadyBuckets covers cold-start runtime readiness from <1s to ~5min.
// Most provider boots land in 5–60s; the long tail catches stuck pulls.
var runtimeReadyBuckets = []float64{1, 2.5, 5, 10, 30, 60, 120, 300, 600}

// Outbound account and workspace deletion checks can wait up to the configured timeout.
var cloudRequestBuckets = []float64{0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30}

// prMergeSecondsBuckets covers PR-open → PR-merged latency from minutes to weeks.
var prMergeSecondsBuckets = []float64{
	300, 900, 1800,
	3600, 2 * 3600, 6 * 3600, 12 * 3600,
	24 * 3600, 2 * 24 * 3600, 7 * 24 * 3600, 30 * 24 * 3600,
}

// businessEventMetrics holds the PR3 collectors. Kept in a separate struct
// so business.go (PR2 task lifecycle / LLM) stays focused; both are exposed
// through the same BusinessMetrics receiver and the same Collectors() slice.
type businessEventMetrics struct {
	signup                   *prometheus.CounterVec
	workspaceCreated         *prometheus.CounterVec
	issueCreated             *prometheus.CounterVec
	chatMessageSent          *prometheus.CounterVec
	agentCreated             *prometheus.CounterVec
	squadCreated             *prometheus.CounterVec
	autopilotCreated         *prometheus.CounterVec
	issueExecuted            *prometheus.CounterVec
	runtimeRegistered        *prometheus.CounterVec
	runtimeReady             *prometheus.CounterVec
	runtimeReadySeconds      *prometheus.HistogramVec
	runtimeFailed            *prometheus.CounterVec
	runtimeOffline           *prometheus.CounterVec
	daemonWSMessageReceived  *prometheus.CounterVec
	autopilotRunStarted      *prometheus.CounterVec
	autopilotRunTerminal     *prometheus.CounterVec
	autopilotRunSkipped      *prometheus.CounterVec
	webhookDelivery          *prometheus.CounterVec
	webhookRateLimited       *prometheus.CounterVec
	githubEventReceived      *prometheus.CounterVec
	githubPRReview           *prometheus.CounterVec
	githubPRMergeSeconds     prometheus.Histogram
	cloudRequest             *prometheus.CounterVec
	cloudRequestDurationSecs *prometheus.HistogramVec
	chatOutputLocalPath      *prometheus.CounterVec
}

func newBusinessEventMetrics() *businessEventMetrics {
	return &businessEventMetrics{
		signup: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_signup_total",
			Help: "Total user signups (account creations).",
		}, metricLabels("multica_signup_total")),
		workspaceCreated: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_workspace_created_total",
			Help: "Total workspaces created.",
		}, metricLabels("multica_workspace_created_total")),
		issueCreated: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_issue_created_total",
			Help: "Total issues created (any source).",
		}, metricLabels("multica_issue_created_total")),
		chatMessageSent: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_chat_message_sent_total",
			Help: "Total user chat messages sent (excludes agent replies).",
		}, metricLabels("multica_chat_message_sent_total")),
		agentCreated: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_agent_created_total",
			Help: "Total agents created.",
		}, metricLabels("multica_agent_created_total")),
		squadCreated: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_squad_created_total",
			Help: "Total squads created.",
		}, metricLabels("multica_squad_created_total")),
		autopilotCreated: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_autopilot_created_total",
			Help: "Total autopilots created.",
		}, metricLabels("multica_autopilot_created_total")),
		issueExecuted: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_issue_executed_total",
			Help: "First task completion per issue (per-issue exactly-once activation keystone).",
		}, metricLabels("multica_issue_executed_total")),
		runtimeRegistered: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_runtime_registered_total",
			Help: "Total first-time runtime registrations.",
		}, metricLabels("multica_runtime_registered_total")),
		runtimeReady: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_runtime_ready_total",
			Help: "Total runtimes that reached ready state.",
		}, metricLabels("multica_runtime_ready_total")),
		runtimeReadySeconds: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:    "multica_runtime_ready_seconds",
			Help:    "Time from runtime registration to ready (seconds).",
			Buckets: runtimeReadyBuckets,
		}, metricLabels("multica_runtime_ready_seconds")),
		runtimeFailed: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_runtime_failed_total",
			Help: "Total runtime failures by canonical reason.",
		}, metricLabels("multica_runtime_failed_total")),
		runtimeOffline: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_runtime_offline_total",
			Help: "Total runtime offline transitions.",
		}, metricLabels("multica_runtime_offline_total")),
		daemonWSMessageReceived: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_daemon_ws_message_received_total",
			Help: "Total daemon WebSocket inbound messages by handler kind.",
		}, metricLabels("multica_daemon_ws_message_received_total")),
		autopilotRunStarted: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_autopilot_run_started_total",
			Help: "Total autopilot runs started.",
		}, metricLabels("multica_autopilot_run_started_total")),
		autopilotRunTerminal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_autopilot_run_terminal_total",
			Help: "Total autopilot runs that reached a terminal status.",
		}, metricLabels("multica_autopilot_run_terminal_total")),
		autopilotRunSkipped: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_autopilot_run_skipped_total",
			Help: "Total autopilot runs that admission-skipped (concurrency / cooldown / other).",
		}, metricLabels("multica_autopilot_run_skipped_total")),
		webhookDelivery: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_webhook_delivery_total",
			Help: "Total inbound webhook deliveries by provider and outcome.",
		}, metricLabels("multica_webhook_delivery_total")),
		webhookRateLimited: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_webhook_rate_limited_total",
			Help: "Total webhook admissions or worker dispatches delayed by a bounded safety gate.",
		}, metricLabels("multica_webhook_rate_limited_total")),
		githubEventReceived: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_github_event_received_total",
			Help: "Total GitHub webhook events received by event kind and action.",
		}, metricLabels("multica_github_event_received_total")),
		githubPRReview: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_github_pr_review_total",
			Help: "Total GitHub pull request reviews observed by result.",
		}, metricLabels("multica_github_pr_review_total")),
		githubPRMergeSeconds: prometheus.NewHistogram(prometheus.HistogramOpts{
			Name:    "multica_github_pr_merge_seconds",
			Help:    "Time from PR opened to merged (seconds).",
			Buckets: prMergeSecondsBuckets,
		}),
		cloudRequest: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_cloudruntime_request_total",
			Help: "Total outbound Multica Cloud requests by op and status bucket.",
		}, metricLabels("multica_cloudruntime_request_total")),
		cloudRequestDurationSecs: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:    "multica_cloudruntime_request_duration_seconds",
			Help:    "Outbound Multica Cloud request duration (seconds).",
			Buckets: cloudRequestBuckets,
		}, metricLabels("multica_cloudruntime_request_duration_seconds")),
		chatOutputLocalPath: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "multica_chat_output_local_path_total",
			Help: "Total agent chat replies that referenced a runtime-local path, by evidence kind. Observation only — the reply is still delivered.",
		}, metricLabels("multica_chat_output_local_path_total")),
	}
}

func (e *businessEventMetrics) collectors() []prometheus.Collector {
	if e == nil {
		return nil
	}
	return []prometheus.Collector{
		e.signup,
		e.workspaceCreated,
		e.issueCreated,
		e.chatMessageSent,
		e.agentCreated,
		e.squadCreated,
		e.autopilotCreated,
		e.issueExecuted,
		e.runtimeRegistered,
		e.runtimeReady,
		e.runtimeReadySeconds,
		e.runtimeFailed,
		e.runtimeOffline,
		e.daemonWSMessageReceived,
		e.autopilotRunStarted,
		e.autopilotRunTerminal,
		e.autopilotRunSkipped,
		e.webhookDelivery,
		e.webhookRateLimited,
		e.githubEventReceived,
		e.githubPRReview,
		e.githubPRMergeSeconds,
		e.cloudRequest,
		e.cloudRequestDurationSecs,
		e.chatOutputLocalPath,
	}
}

func (m *BusinessMetrics) RecordSignup(labelSignupSource string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.signup.WithLabelValues(NormalizeSignupSource(labelSignupSource)).Inc()
}

func (m *BusinessMetrics) RecordWorkspaceCreated(labelSource string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.workspaceCreated.WithLabelValues(NormalizeTaskSource(labelSource)).Inc()
}

func (m *BusinessMetrics) RecordIssueCreated(labelSource string, labelPlatform string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.issueCreated.WithLabelValues(
		NormalizeTaskSource(labelSource),
		NormalizePlatform(labelPlatform),
	).Inc()
}

func (m *BusinessMetrics) RecordChatMessageSent(labelPlatform string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.chatMessageSent.WithLabelValues(NormalizePlatform(labelPlatform)).Inc()
}

func (m *BusinessMetrics) RecordAgentCreated(labelRuntimeMode string, labelSource string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.agentCreated.WithLabelValues(
		NormalizeRuntimeMode(labelRuntimeMode),
		NormalizeTaskSource(labelSource),
	).Inc()
}

func (m *BusinessMetrics) RecordSquadCreated() {
	if m == nil || m.events == nil {
		return
	}
	m.events.squadCreated.WithLabelValues().Inc()
}

func (m *BusinessMetrics) RecordAutopilotCreated(labelCadence string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.autopilotCreated.WithLabelValues(NormalizeAutopilotCadence(labelCadence)).Inc()
}

func (m *BusinessMetrics) RecordIssueExecuted(labelSource string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.issueExecuted.WithLabelValues(NormalizeTaskSource(labelSource)).Inc()
}

func (m *BusinessMetrics) RecordRuntimeRegistered(labelRuntimeMode string, labelProvider string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.runtimeRegistered.WithLabelValues(
		NormalizeRuntimeMode(labelRuntimeMode),
		NormalizeRuntimeProvider(labelProvider),
	).Inc()
}

func (m *BusinessMetrics) RecordRuntimeReady(labelRuntimeMode string, labelProvider string, labelReadyDurationMs int64) {
	if m == nil || m.events == nil {
		return
	}
	runtimeMode := NormalizeRuntimeMode(labelRuntimeMode)
	provider := NormalizeRuntimeProvider(labelProvider)
	m.events.runtimeReady.WithLabelValues(runtimeMode, provider).Inc()
	if d := labelReadyDurationMs; d > 0 {
		m.events.runtimeReadySeconds.WithLabelValues(runtimeMode, provider).Observe(float64(d) / 1000.0)
	}
}

func (m *BusinessMetrics) RecordRuntimeFailed(labelRuntimeMode string, labelProvider string, labelFailureReason string, labelRecoverable bool) {
	if m == nil || m.events == nil {
		return
	}
	m.events.runtimeFailed.WithLabelValues(
		NormalizeRuntimeMode(labelRuntimeMode),
		NormalizeRuntimeProvider(labelProvider),
		NormalizeFailureReason(labelFailureReason),
		boolLabel(labelRecoverable),
	).Inc()
}

func (m *BusinessMetrics) RecordRuntimeOffline(labelRuntimeMode string, labelProvider string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.runtimeOffline.WithLabelValues(
		NormalizeRuntimeMode(labelRuntimeMode),
		NormalizeRuntimeProvider(labelProvider),
	).Inc()
}

func (m *BusinessMetrics) RecordAutopilotRunStarted(labelCadence string, labelTriggerKind string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.autopilotRunStarted.WithLabelValues(
		NormalizeAutopilotCadence(labelCadence),
		NormalizeAutopilotTrigger(labelTriggerKind),
	).Inc()
}

func (m *BusinessMetrics) RecordAutopilotRunCompleted(labelCadence string, labelTriggerKind string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.autopilotRunTerminal.WithLabelValues(
		NormalizeAutopilotCadence(labelCadence),
		NormalizeAutopilotTrigger(labelTriggerKind),
		"completed",
	).Inc()
}

func (m *BusinessMetrics) RecordAutopilotRunFailed(labelCadence string, labelTriggerKind string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.autopilotRunTerminal.WithLabelValues(
		NormalizeAutopilotCadence(labelCadence),
		NormalizeAutopilotTrigger(labelTriggerKind),
		"failed",
	).Inc()
}

// RecordAutopilotRunSkipped counts an autopilot admission-skip with reason.
func (m *BusinessMetrics) RecordAutopilotRunSkipped(cadence, reason string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.autopilotRunSkipped.WithLabelValues(
		NormalizeAutopilotCadence(cadence),
		NormalizeAutopilotSkipReason(reason),
	).Inc()
}

// RecordWebhookDelivery counts an inbound webhook outcome.
func (m *BusinessMetrics) RecordWebhookDelivery(provider, status string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.webhookDelivery.WithLabelValues(
		NormalizeWebhookProvider(provider),
		NormalizeWebhookDeliveryStatus(status),
	).Inc()
}

func (m *BusinessMetrics) RecordWebhookRateLimited(gate string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.webhookRateLimited.WithLabelValues(NormalizeWebhookRateLimitGate(gate)).Inc()
}

// RecordGithubEventReceived counts a GitHub webhook event by event kind / action.
func (m *BusinessMetrics) RecordGithubEventReceived(eventKind, action string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.githubEventReceived.WithLabelValues(
		NormalizeGithubEventKind(eventKind),
		NormalizeGithubAction(action),
	).Inc()
}

// RecordGithubPRReview counts a PR review observation by result.
func (m *BusinessMetrics) RecordGithubPRReview(result string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.githubPRReview.WithLabelValues(NormalizeGithubPRReviewResult(result)).Inc()
}

// ObserveGithubPRMergeSeconds records open→merge latency in seconds.
// Negative or zero values are ignored.
func (m *BusinessMetrics) ObserveGithubPRMergeSeconds(seconds float64) {
	if m == nil || m.events == nil || seconds <= 0 {
		return
	}
	m.events.githubPRMergeSeconds.Observe(seconds)
}

// RecordCloudRequest counts an outbound Multica Cloud call by op +
// status bucket and observes its duration.
func (m *BusinessMetrics) RecordCloudRequest(op, status string, durationSeconds float64) {
	if m == nil || m.events == nil {
		return
	}
	op = NormalizeCloudOp(op)
	status = NormalizeCloudStatus(status)
	m.events.cloudRequest.WithLabelValues(op, status).Inc()
	if durationSeconds >= 0 {
		m.events.cloudRequestDurationSecs.WithLabelValues(op).Observe(durationSeconds)
	}
}

// RecordChatOutputLocalPath counts a chat reply that referenced a runtime-local
// path, by evidence kind ("file_url" / "workdir_path").
//
// Observation only: the reply is delivered either way. The server cannot judge
// these paths the way the CLI lint can — it has no access to the daemon's
// filesystem to stat them — so this measures whether the MUL-4899 prompt
// contract is landing, and must never gate delivery on a lexical guess. The
// label is a closed enum precisely so no fragment of the path or reply body can
// reach Prometheus.
func (m *BusinessMetrics) RecordChatOutputLocalPath(kind string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.chatOutputLocalPath.WithLabelValues(NormalizeChatOutputLocalPathKind(kind)).Inc()
}

// RecordDaemonWSMessageReceived counts an inbound daemon WS message by handler kind.
func (m *BusinessMetrics) RecordDaemonWSMessageReceived(kind string) {
	if m == nil || m.events == nil {
		return
	}
	m.events.daemonWSMessageReceived.WithLabelValues(NormalizeDaemonWSKind(kind)).Inc()
}

// ---- property accessors ---------------------------------------------------

func boolLabel(b bool) string {
	if b {
		return "true"
	}
	return "false"
}
