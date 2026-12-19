package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"github.com/multica-ai/multica/server/internal/agentsecret"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/attachmentpreview"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/cloudclient"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/daemonws"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/extension"
	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/gitca"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/integrations/channel"
	"github.com/multica-ai/multica/server/internal/integrations/channel/engine"
	"github.com/multica-ai/multica/server/internal/integrations/lark"
	"github.com/multica-ai/multica/server/internal/integrations/weixin"
	"github.com/multica-ai/multica/server/internal/mcpoauth"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/publicmcp"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/storage"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/featureflag"
	"github.com/multica-ai/multica/server/pkg/llm"
	publicapiv1 "github.com/multica-ai/multica/server/pkg/publicapi/v1"
)

var defaultOrigins = []string{
	"http://localhost:3000", // Next.js dev
	"http://localhost:5173", // electron-vite dev
	"http://localhost:5174", // electron-vite dev (fallback port)
}

const pluginBridgePrefix = "/api/plugin-bridge/v1"

// corsAllowedHeaders must list every header the browser clients send. A header
// missing here fails the preflight, so the request never reaches the handler at
// all — the failure looks nothing like "the server ignored my header".
// X-Client-Capabilities in particular was daemon-only (a Go client, never
// preflighted) until the web app started advertising chat-draft-restore-v1 on
// cancel.
var corsAllowedHeaders = []string{
	"X-Multica-Local",
	"Accept",
	"Authorization",
	"Content-Type",
	"Idempotency-Key",
	"If-Match",
	"X-Workspace-ID",
	"X-Workspace-Slug",
	"X-Request-ID",
	"X-Agent-ID",
	"X-Task-ID",
	"X-CSRF-Token",
	"X-Client-Platform",
	"X-Client-Version",
	"X-Client-OS",
	"X-Client-Capabilities",
	// Sent by the host page when it relays a plugin surface's Action API call.
	"X-Multica-Plugin-Installation",
}

// corsExposedHeaders lists response headers browser clients are allowed to read.
// Without this a custom response header is silently unreadable from JS on a
// cross-origin request (only the CORS-safelisted response headers are exposed by
// default) — the header arrives on the wire and then disappears, which looks
// exactly like the server never sent it.
//
// Referencing the handler constant rather than re-typing the string keeps a
// rename from quietly switching the signal off (MUL-5492).
var corsExposedHeaders = append([]string{
	"ETag",
	"X-Request-ID",
	handler.HeaderCommentsTruncated,
	handler.HeaderTimelineTruncated,
	handler.HeaderActiveRunsTruncated,
	handler.HeaderAgentTasksNextCursor,
}, middleware.APIRateLimitHeaders()...)

// logSecretboxGateDisabled explains why a secretbox-gated integration stayed
// off. A key that reached the process but fails to decode (invalid base64,
// wrong length) is an operator error the old blanket "not set" message hid:
// the operator reads "not set", goes to debug their env plumbing, and the real
// reason — the value arrived and was simply invalid — never surfaces
// (#9036). Distinguish the two so the log answers the question the operator
// will actually ask next.
func logSecretboxGateDisabled(label, envVar string, err error) {
	if os.Getenv(envVar) != "" {
		slog.Warn(label+" disabled ("+envVar+" is set but invalid)", "reason", err)
		return
	}
	slog.Info(label + " disabled (" + envVar + " not set)")
}

// newSecretBox seals with key and also opens ciphertext sealed under the
// optional envVar+"_PREVIOUS" key, so a key can be replaced while existing
// rows are re-encrypted.
func newSecretBox(envVar string, key []byte) (*secretbox.Box, error) {
	previous, err := secretbox.LoadPreviousKey(envVar)
	if err != nil {
		return nil, err
	}
	if previous == nil {
		return secretbox.New(key)
	}
	slog.Info("secretbox: previous key configured; opening ciphertext sealed under either key", "env", envVar+secretbox.PreviousKeySuffix)
	return secretbox.New(key, previous)
}

func registerPluginActionRoutes(r chi.Router, h *handler.Handler) {
	r.Get(publicapiv1.PathContext, h.GetPluginContext)
	r.Get(publicapiv1.PathIssue, h.GetPluginIssue)
	r.Patch(publicapiv1.PathIssue, h.PatchPluginIssue)
	r.Get(publicapiv1.PathIssueComments, h.ListPluginComments)
	r.Post(publicapiv1.PathIssueComments, h.CreatePluginComment)
	r.Get(publicapiv1.PathTaskMessages, h.ListPluginTaskMessages)
	r.Get(publicapiv1.PathStorageScope, h.ListPluginStorage)
	r.Get(publicapiv1.PathStorageValue, h.GetPluginStorage)
	r.Put(publicapiv1.PathStorageValue, h.PutPluginStorage)
	r.Delete(publicapiv1.PathStorageValue, h.DeletePluginStorage)
}

func allowedOrigins() []string {
	raw := strings.TrimSpace(os.Getenv("CORS_ALLOWED_ORIGINS"))
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("FRONTEND_ORIGIN"))
	}
	if raw == "" {
		return defaultOrigins
	}

	parts := strings.Split(raw, ",")
	origins := make([]string, 0, len(parts))
	for _, part := range parts {
		origin := strings.TrimSpace(part)
		if origin != "" {
			origins = append(origins, origin)
		}
	}
	if len(origins) == 0 {
		return defaultOrigins
	}
	return origins
}

// appURLFromEnv resolves the user-facing web app URL. It prefers
// MULTICA_APP_URL and falls back to FRONTEND_ORIGIN, matching how the backend
// resolves the app URL elsewhere (handler.daemonSetupURLsFromEnv) and the CLI
// login flow (cmd/multica resolveAppURL). Empty when neither is set.
func appURLFromEnv() string {
	if v := strings.TrimRight(strings.TrimSpace(os.Getenv("MULTICA_APP_URL")), "/"); v != "" {
		return v
	}
	return strings.TrimRight(strings.TrimSpace(os.Getenv("FRONTEND_ORIGIN")), "/")
}

// pluginActionBaseURL resolves the versioned public base a hook handler calls
// back into. Managed deployments give the Plugin API its own hostname through
// MULTICA_PLUGIN_API_URL; self-hosted and local deployments can leave it empty
// and serve the same /v1 contract on MULTICA_PUBLIC_URL.
func pluginActionBaseURL(publicURL string) string {
	if value := strings.TrimRight(strings.TrimSpace(os.Getenv("MULTICA_PLUGIN_API_URL")), "/"); value != "" {
		return value
	}
	publicURL = strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if publicURL == "" {
		return ""
	}
	return publicURL + publicapiv1.BasePath
}

// parseTrustedProxies parses a comma-separated list of CIDR prefixes from the
// MULTICA_TRUSTED_PROXIES env var. Invalid entries are dropped with a single
// warn-line per entry rather than crashing the server — a typo in one CIDR
// shouldn't take the whole API down. Returns nil for empty input, which the
// rate limiter treats as "trust no proxy headers, use RemoteAddr only".
func parseTrustedProxies(raw string) []netip.Prefix {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var out []netip.Prefix
	for _, part := range strings.Split(raw, ",") {
		s := strings.TrimSpace(part)
		if s == "" {
			continue
		}
		p, err := netip.ParsePrefix(s)
		if err != nil {
			slog.Warn("MULTICA_TRUSTED_PROXIES: ignoring invalid CIDR",
				"value", s, "error", err)
			continue
		}
		out = append(out, p)
	}
	return out
}

// normalizeServerVersion maps the unstamped "dev" default (main.go's
// `version` var, unchanged when the binary wasn't built with
// -X main.version=<tag>) to an empty string. handler.Config.ServerVersion
// feeds /api/config's server_version field with omitempty, so an empty
// string hides the Help popover's version row instead of rendering
// "Server version dev" for a local `go build`/`go run` or a self-hosted
// `docker build` without --build-arg VERSION.
func normalizeServerVersion(v string) string {
	if v == "dev" {
		return ""
	}
	return v
}

// NewRouter creates the fully-configured Chi router with all middleware and routes.
// rdb is optional: when non-nil the runtime local-skill request stores are
// swapped for Redis-backed implementations so multiple API nodes share the
// same pending queue (required for multi-node prod). This should be a request
// path Redis client, not the realtime relay's blocking read client. A nil rdb
// keeps the default in-memory stores which are fine for single-node dev and
// tests.
func NewRouter(pool *pgxpool.Pool, hub *realtime.Hub, bus *events.Bus, analyticsClient analytics.Client, rdb redis.UniversalClient) chi.Router {
	r, _ := NewRouterWithOptions(pool, hub, bus, analyticsClient, rdb, RouterOptions{})
	return r
}

type RouterOptions struct {
	// AgentSecrets seals agent env / args / MCP config at rest. Nil keeps
	// plaintext storage; main loads it with loadAgentSecrets.
	AgentSecrets        *agentsecret.Codec
	InboxReadMetrics    *obsmetrics.InboxReadMetrics
	HTTPMetrics         *obsmetrics.HTTPMetrics
	BusinessMetrics     *obsmetrics.BusinessMetrics
	ChannelLeaseMetrics *obsmetrics.ChannelLeaseMetrics
	// ChannelLeaseRedis is a dedicated non-blocking Redis client/pool. It is
	// required only when CHANNEL_WS_LEASE_BACKEND=redis.
	ChannelLeaseRedis redis.UniversalClient
	DaemonHub         *daemonws.Hub
	DaemonWakeup      service.TaskWakeupNotifier
	FeatureFlags      *featureflag.Service
	// HeartbeatScheduler, when non-nil, replaces the default synchronous
	// passthrough scheduler on the constructed Handler. main.go injects a
	// BatchedHeartbeatScheduler here so the caller can also drive Run/Stop;
	// tests leave this nil and get the legacy synchronous behavior.
	HeartbeatScheduler handler.HeartbeatScheduler
	// LLMMaxRetries carries the parsed MULTICA_LLM_MAX_RETRIES budget. Unlike
	// its three MULTICA_LLM_* siblings it is injected rather than read here,
	// because an invalid value must fail the boot and only main() can exit —
	// terminating the process from inside a router constructor would also kill
	// any test that happened to have the variable set. nil means unset, which
	// is what tests and NewRouter get.
	LLMMaxRetries *llm.RetryOverride
	// LLMDisableThinking carries the parsed MULTICA_LLM_DISABLE_THINKING
	// switch. It follows its LLMMaxRetries sibling in being injected rather
	// than read here, for the same fail-the-boot-in-main-only reason: the raw
	// value is validated by parseLLMDisableThinking before the router exists.
	LLMDisableThinking bool
	// APIRateLimitRedis is the API rate limiter's client. It must honor
	// context deadlines (ContextTimeoutEnabled) so a slow Redis admits
	// requests instead of delaying them. Nil falls back to the store client.
	APIRateLimitRedis redis.UniversalClient
}

func buildChannelSupervisor(
	installations engine.InstallationStore,
	postgresLeases engine.LeaseStore,
	registry *channel.Registry,
	inbound channel.InboundHandler,
	opts RouterOptions,
) *engine.Supervisor {
	cfg, err := channelSupervisorConfigFromEnv(opts.ChannelLeaseMetrics)
	if err != nil {
		slog.Error("channel engine: invalid lease configuration; supervisor disabled", "error", err)
		return nil
	}

	backend := strings.ToLower(strings.TrimSpace(os.Getenv("CHANNEL_WS_LEASE_BACKEND")))
	if backend == "" {
		backend = "postgres"
	}
	var leases engine.LeaseStore
	switch backend {
	case "postgres":
		leases = postgresLeases
	case "redis":
		if opts.ChannelLeaseRedis == nil {
			slog.Error("channel engine: Redis lease backend selected but REDIS_URL is missing or invalid; supervisor disabled")
			return nil
		}
		namespace := strings.TrimSpace(os.Getenv("CHANNEL_WS_LEASE_NAMESPACE"))
		redisLeases, err := engine.NewRedisLeaseStore(opts.ChannelLeaseRedis, namespace)
		if err != nil {
			slog.Error("channel engine: Redis lease configuration invalid; supervisor disabled", "error", err)
			return nil
		}
		readyCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err = redisLeases.Ready(readyCtx)
		cancel()
		if err != nil {
			slog.Error("channel engine: Redis lease backend unavailable; supervisor disabled", "error", err)
			return nil
		}
		leases = redisLeases
	default:
		slog.Error("channel engine: unsupported CHANNEL_WS_LEASE_BACKEND; supervisor disabled", "backend", backend)
		return nil
	}

	slog.Info("channel engine: lease backend configured",
		"backend", backend,
		"ttl", cfg.LeaseTTL.String(),
		"renew_interval", cfg.LeaseRenewInterval.String(),
		"poll_interval", cfg.PollInterval.String(),
	)
	return engine.NewSupervisor(installations, leases, registry, inbound, cfg)
}

// channelLeasePollInterval is how often a Supervisor scans for installations
// it should be holding, and therefore how long a WebSocket lease takes to
// finish moving to another replica.
//
// Read through one function because two places are sized by it: the supervisor
// itself, and the WeCom cross-replica dispatcher's re-offer chain — a frame
// that arrives mid-move has to stay offerable until the move completes, and
// pinning that to a constant of its own would let the two drift apart on any
// deployment that tunes the knob.
func channelLeasePollInterval() (time.Duration, error) {
	return strictPositiveDurationEnv("CHANNEL_WS_LEASE_POLL_INTERVAL", 30*time.Second)
}

func channelSupervisorConfigFromEnv(leaseMetrics *obsmetrics.ChannelLeaseMetrics) (engine.Config, error) {
	ttl, err := strictPositiveDurationEnv("CHANNEL_WS_LEASE_TTL", 180*time.Second)
	if err != nil {
		return engine.Config{}, err
	}
	renew, err := strictPositiveDurationEnv("CHANNEL_WS_LEASE_RENEW_INTERVAL", 60*time.Second)
	if err != nil {
		return engine.Config{}, err
	}
	poll, err := channelLeasePollInterval()
	if err != nil {
		return engine.Config{}, err
	}
	retry, err := strictPositiveDurationEnv("CHANNEL_WS_LEASE_ERROR_RETRY_INTERVAL", 5*time.Second)
	if err != nil {
		return engine.Config{}, err
	}
	margin, err := strictPositiveDurationEnv("CHANNEL_WS_LEASE_EXPIRY_SAFETY_MARGIN", 5*time.Second)
	if err != nil {
		return engine.Config{}, err
	}
	cfg := engine.Config{
		LeaseTTL:                ttl,
		LeaseRenewInterval:      renew,
		PollInterval:            poll,
		LeaseErrorRetryInterval: retry,
		LeaseExpirySafetyMargin: margin,
		LeaseMetrics:            leaseMetrics,
		Logger:                  slog.Default(),
	}
	if err := cfg.Validate(); err != nil {
		return engine.Config{}, err
	}
	return cfg, nil
}

func strictPositiveDurationEnv(name string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback, nil
	}
	value, err := time.ParseDuration(raw)
	if err != nil || value <= 0 {
		return 0, fmt.Errorf("%s must be a positive duration (got %q)", name, raw)
	}
	return value, nil
}

// NewRouterWithOptions builds the fully-configured Chi router and
// returns the *handler.Handler it was constructed from. Callers that
// need to drive background lifecycle on services attached to the
// handler (e.g. starting the Lark inbound Hub under a long-running
// context, calling Wait on shutdown) use the returned handler;
// callers that only need the HTTP handler (tests, the simple
// NewRouter shim) discard the second value.
func NewRouterWithOptions(pool *pgxpool.Pool, hub *realtime.Hub, bus *events.Bus, analyticsClient analytics.Client, rdb redis.UniversalClient, opts RouterOptions) (chi.Router, *handler.Handler) {
	queries := db.New(pool)
	daemonHub := opts.DaemonHub
	if daemonHub == nil {
		daemonHub = daemonws.NewHub()
	}

	// Initialize storage with S3 as primary, fallback to local
	var store storage.Storage
	s3 := storage.NewS3StorageFromEnv()
	if s3 != nil {
		store = s3
	} else {
		local := storage.NewLocalStorageFromEnv()
		if local != nil {
			store = local
		}
	}

	cfSigner := auth.NewCloudFrontSignerFromEnv()
	origins := allowedOrigins()

	serverConfig := handler.Config{
		VCSIntegrationEnabled:    os.Getenv("MULTICA_VCS_INTEGRATION_ENABLED") == "true",
		PublicURL:                strings.TrimRight(strings.TrimSpace(os.Getenv("MULTICA_PUBLIC_URL")), "/"),
		AppURL:                   appURLFromEnv(),
		TrustedProxies:           parseTrustedProxies(os.Getenv("MULTICA_TRUSTED_PROXIES")),
		CloudURL:                 strings.TrimSpace(os.Getenv("MULTICA_CLOUD_URL")),
		CloudServiceToken:        strings.TrimSpace(os.Getenv("MULTICA_CLOUD_SERVICE_TOKEN")),
		CloudTimeout:             35 * time.Second,
		AttachmentDownloadMode:   os.Getenv("ATTACHMENT_DOWNLOAD_MODE"),
		AttachmentDownloadURLTTL: envDuration("ATTACHMENT_DOWNLOAD_URL_TTL", 30*time.Minute),
		MaxPreviewSizeBytes:      attachmentpreview.ConfiguredMaxSizeBytes(os.Getenv("MULTICA_MAX_PREVIEW_SIZE")),
		AttachmentFrameAncestors: origins,
		PluginSurfaceOrigin:      strings.TrimRight(strings.TrimSpace(os.Getenv("MULTICA_PLUGIN_SURFACE_ORIGIN")), "/"),
		LLMAPIKey:                strings.TrimSpace(os.Getenv("MULTICA_LLM_API_KEY")),
		LLMBaseURL:               strings.TrimSpace(os.Getenv("MULTICA_LLM_BASE_URL")),
		LLMDefaultModel:          strings.TrimSpace(os.Getenv("MULTICA_LLM_DEFAULT_MODEL")),
		LLMMaxRetries:            opts.LLMMaxRetries,
		LLMDisableThinking:       opts.LLMDisableThinking,
		ServerVersion:            normalizeServerVersion(version),
		GitExtraCACerts:          gitca.Load(slog.Default()),
	}
	h := handler.New(queries, pool, hub, bus, store, cfSigner, analyticsClient, serverConfig, daemonHub)
	h.Metrics = opts.BusinessMetrics
	if opts.BusinessMetrics != nil {
		h.PRRefresh.SetRecorder(opts.BusinessMetrics)
	}
	h.InboxReads.Metrics = opts.InboxReadMetrics
	h.FeatureFlags = opts.FeatureFlags
	h.AgentSecrets = opts.AgentSecrets
	if h.TaskService != nil {
		h.TaskService.AgentSecrets = opts.AgentSecrets
	}
	h.TaskService.FeatureFlags = opts.FeatureFlags
	h.TaskService.Metrics = opts.BusinessMetrics
	h.IssueService.Metrics = opts.BusinessMetrics
	if opts.BusinessMetrics != nil {
		// Wire the BusinessMetrics receiver into the cloud client so every
		// outbound Multica Cloud request feeds the
		// multica_cloudruntime_request_* metrics (name kept for dashboard
		// continuity).
		if client, ok := h.CloudClient.(*cloudclient.Client); ok {
			client.SetRecorder(opts.BusinessMetrics)
		}
	}
	if opts.DaemonWakeup != nil {
		h.TaskService.Wakeup = opts.DaemonWakeup
		if notifier, ok := opts.DaemonWakeup.(handler.RuntimeProfileRefreshNotifier); ok {
			h.DaemonProfileRefresh = notifier
		}
		if notifier, ok := opts.DaemonWakeup.(handler.WorkspaceSetRefreshNotifier); ok {
			h.DaemonWorkspaceRefresh = notifier
		}
		if notifier, ok := opts.DaemonWakeup.(handler.DaemonPendingWorkNotifier); ok {
			h.DaemonPendingWork = notifier
		}
		if notifier, ok := opts.DaemonWakeup.(service.TaskTerminalNotifier); ok {
			h.TaskService.TerminalWakeup = notifier
		}
		if notifier, ok := opts.DaemonWakeup.(handler.DaemonTaskSupplementNotifier); ok {
			h.DaemonTaskSupplement = notifier
		}
		if notifier, ok := opts.DaemonWakeup.(handler.RuntimeGoneNotifier); ok {
			h.DaemonRuntimeGone = notifier
		}
	}
	// Report interval for transcripts nobody is reading (MUL-11279). Setting it
	// to the daemon default (150ms) turns the slow tier off without a release.
	h.TaskMessageSlowFlushInterval = envDuration("MULTICA_TASK_MESSAGE_SLOW_FLUSH_INTERVAL", handler.DefaultTaskMessageSlowFlushInterval)
	if rdb != nil {
		h.UpdateStore = handler.NewRedisUpdateStore(rdb)
		h.ModelListStore = handler.NewRedisModelListStore(rdb)
		h.ModelCatalogCache = handler.NewRedisModelCatalogCache(rdb)
		h.TaskSupplementClaimGate = handler.NewRedisTaskSupplementClaimGate(rdb)
		h.TaskTranscriptWatch = handler.NewRedisTaskTranscriptWatch(rdb)
		h.LocalSkillListStore = handler.NewRedisLocalSkillListStore(rdb)
		h.LocalSkillImportStore = handler.NewRedisLocalSkillImportStore(rdb)
		h.LivenessStore = handler.NewRedisLivenessStore(rdb)
		h.WebhookRateLimiter = handler.NewRedisWebhookRateLimiter(rdb, handler.DefaultWebhookRateLimit())
		h.WebhookIPRateLimiter = handler.NewRedisWebhookIPRateLimiter(rdb, handler.DefaultWebhookIPRateLimit())
		h.WebhookAbsoluteIPRateLimiter = handler.NewRedisWebhookAbsoluteIPRateLimiter(rdb, handler.DefaultWebhookAbsoluteIPRateLimit())
	}

	// Register only configured channel adapters. The supervisor skips historical
	// installations whose channel type no longer has a registered factory.
	channelRegistry := channel.NewRegistry()
	channelRouter := engine.NewRouter(h.IssueService, h.TaskService, queries, engine.RouterConfig{
		Logger: slog.Default(), Lifecycle: h,
	})
	// Debounce the per-session run trigger so a burst of messages collapses
	// into one agent run instead of one per message (MUL-2968).
	channelRouter.EnableRunBatching(engine.DefaultChatRunBatchWindow)
	h.ChannelRouter = channelRouter
	// Media intent-ledger reconciler: settles uploaded-but-unbound objects.
	// Built ONLY when a storage backend exists — store is nil when S3 is not
	// configured and the local upload dir failed to initialize, and a
	// reconciler with nil Storage would panic the worker goroutine on the
	// first unreferenced row (ledger rows can pre-exist from a boot where
	// storage WAS configured). Without storage the resolver skips every
	// upload, so no new rows appear and the ledger simply waits for a boot
	// with working storage. Started from main.go as its own worker.
	if store != nil {
		h.ChannelMediaReconciler = &service.ChannelMediaReconciler{
			Queries: queries,
			Storage: store,
			Logger:  slog.Default(),
		}
	}
	// Both bundled backends delete by prefix; started from main.go.
	if prefixStore, ok := store.(storage.PrefixStorage); ok {
		h.WorkspaceObjectPurger = &service.WorkspaceObjectPurger{
			Queries: queries,
			Storage: prefixStore,
			Logger:  slog.Default(),
		}
	}
	installationStore := lark.NewChannelInstallationStore(queries)
	h.ChannelSupervisor = buildChannelSupervisor(
		installationStore,
		installationStore,
		channelRegistry,
		channelRouter.Handle,
		opts,
	)

	// Lark integration. Only wired when MULTICA_LARK_SECRET_KEY is set:
	// the InstallationService refuses to fall back to plaintext storage
	// for app_secret, and the BindingTokenService cannot mint usable
	// tokens without it either. When the key is absent the Lark
	// handlers return 503 with a clear message; the rest of the server
	// continues to start so self-host deployments that have not opted
	// in to Lark are unaffected. Feishu registers its Factory + ResolverSet
	// into the channel engine above.
	if larkKey, err := secretbox.LoadKey("MULTICA_LARK_SECRET_KEY"); err == nil {
		box, err := newSecretBox("MULTICA_LARK_SECRET_KEY", larkKey)
		if err != nil {
			slog.Error("lark: secretbox.New failed; lark integration disabled", "error", err)
		} else {
			installSvc, err := lark.NewInstallationService(queries, box)
			if err != nil {
				slog.Error("lark: InstallationService init failed; lark integration disabled", "error", err)
			} else {
				h.LarkInstallations = installSvc
				h.LarkBindingTokens = lark.NewBindingTokenService(queries, pool)
				slog.Info("lark integration enabled")

				// APIClient: wire the real Lark Open Platform HTTP client
				// (IM v1 send/patch + binding-prompt + bot info). Setting
				// MULTICA_LARK_SECRET_KEY is the operator's opt-in for
				// the integration as a whole; we don't expose a separate
				// "HTTP enabled" knob because the inbound dispatcher
				// without outbound replies is not a useful production
				// state, and CI / integration tests that want to avoid
				// real Lark traffic can point MULTICA_LARK_HTTP_BASE_URL
				// at a mock server.
				//
				// MULTICA_LARK_HTTP_BASE_URL is an OPTIONAL deployment-wide
				// override. Normal operation leaves it empty: each call then
				// resolves its open-platform host from the installation's
				// region (open.feishu.cn vs open.larksuite.com), so one
				// deployment serves both clouds. Set it only to force every
				// installation onto one host — a proxy, a mock for tests, or
				// a single-cloud staging setup.
				larkClient := lark.NewHTTPAPIClient(lark.HTTPClientConfig{
					BaseURL: strings.TrimSpace(os.Getenv("MULTICA_LARK_HTTP_BASE_URL")),
					Logger:  slog.Default(),
				})
				h.LarkAPIClient = larkClient

				// Channel-backed store: routes the lark package's DB seams
				// onto the channel_* tables (MUL-3515). Interface-wired
				// consumers (patcher, typing indicator, dispatcher, hub,
				// backfills) take it directly; the constructor-based services
				// wrap *db.Queries internally, so they keep taking queries.
				cs := lark.NewChannelStore(queries)
				patcher := lark.NewPatcher(cs, installSvc, larkClient, lark.PatcherConfig{AppURL: appURLFromEnv()})
				if store != nil && patcher.SetAttachments(store) {
					h.DeclareChannelFileDelivery(string(channel.TypeFeishu))
				}
				patcher.Register(bus)

				// Typing indicator: shows a "processing" reaction on the user's
				// message while the agent is working. Terminal cleanup has its own
				// budget, with a durable retry worker for failed or missed cleanup.
				typingIndicator := lark.NewTypingIndicatorManager(larkClient, installSvc, cs, slog.Default())
				patcher.SetTypingIndicatorManager(typingIndicator)
				h.LarkTyping = typingIndicator

				// Inbound pipeline seams: lark_inbound_audit logger and the
				// shared channel-agnostic chat-session service. They back the
				// Feishu ResolverSet that the engine.Router runs through,
				// sharing the same IssueService + TaskService that back HTTP, so
				// /issue-created issues share counter, dup guard, project
				// boundary, broadcast, analytics and agent-enqueue with the rest
				// of the product. Feishu is just another consumer of the shared
				// engine.ChatSession (channel_type-keyed); the Lark session
				// titles preserve the pre-cutover wording.
				auditLogger := lark.NewAuditLogger(queries)
				feishuSession := engine.NewChatSession(queries, pool, channel.TypeFeishu, engine.SessionTitles{
					Group:    "Lark group chat",
					Direct:   "Lark direct message",
					Fallback: "Lark chat",
				})

				// OutcomeReplier wires the outbound side: NeedsBinding /
				// AgentOffline / AgentArchived / issue-created translate to a
				// Lark-side reply card. Requires the real APIClient and the
				// binding token service; otherwise it falls back to the noop
				// replier (outcomes logged, not delivered). We only register
				// it on the ResolverSet when it can actually deliver, so a
				// pre-outbound deployment pays no reply-goroutine cost.
				replier := lark.NewLarkOutcomeReplier(lark.OutcomeReplierConfig{
					APIClient:   larkClient,
					BindingSvc:  h.LarkBindingTokens,
					Credentials: installSvc,
					Queries:     queries,
					AppURL:      appURLFromEnv(),
					Logger:      slog.Default(),
				})
				var resolverReplier lark.OutcomeReplier
				if larkClient.IsConfigured() {
					resolverReplier = replier
				}

				// Feishu adapter (MUL-3620): the WSLongConnConnector talks
				// Lark's long-conn protocol over gorilla/websocket and wraps
				// every read with a ctx-cancel watchdog so lease loss /
				// shutdown breaks the blocking ReadMessage in bounded time —
				// the invariant §4.4 leans on. If the endpoint fetcher fails
				// to initialize (bad MULTICA_LARK_CALLBACK_BASE_URL or
				// similar), buildLarkConnector logs and falls back to the
				// NoopConnector so the lease / supervisor lifecycle still runs
				// against real DB rows — inbound messages are silently dropped
				// until the config is fixed, with the boot log labelling the
				// mode "noop".
				//
				// Registering the Factory (connect/send) + ResolverSet
				// (inbound pipeline seams) is all it takes to add the platform
				// to the engine — no engine edit.
				connector, connectorLabel := buildLarkConnector(installSvc, larkClient)
				lark.RegisterFeishu(channelRegistry, lark.FeishuChannelDeps{
					Connector:   connector,
					APIClient:   larkClient,
					Credentials: installSvc,
					Logger:      slog.Default(),
				})
				mediaResolver := lark.NewFeishuMediaResolver(larkClient, installSvc, store, engine.NewDBMediaIntentLedger(queries), slog.Default())
				channelRouter.Register(channel.TypeFeishu, lark.NewFeishuResolverSet(
					cs, feishuSession, auditLogger, resolverReplier, typingIndicator, mediaResolver,
				))
				slog.Info("lark inbound pipeline wired", "connector", connectorLabel)

				// One-shot union_id backfill for installations created
				// before migration 112 added bot_union_id. Runs off the
				// hot startup path so a slow Lark round-trip cannot block
				// HTTP listener boot. New installs already write
				// bot_union_id during the device-flow finalize, so this
				// is bridge code — it will simply find no rows to update
				// on a fresh deployment and exit. MUL-2671.
				go lark.BackfillBotUnionIDs(context.Background(), cs, larkClient, installSvc, slog.Default())
				go lark.BackfillLegacyInboundReceipts(context.Background(), cs, slog.Default())

				// Upgrade repair for deployments that ran the whole
				// integration against Lark international via the deployment-
				// wide base-URL override before per-installation region
				// existed: migration 116 backfilled their rows to 'feishu',
				// so relabel them to 'lark' (their true cloud) before the
				// operator clears the override. No-op on mainland / fresh
				// deployments. Off the hot startup path like the union_id
				// backfill. MUL-3083.
				go lark.BackfillRegionFromLegacyOverride(context.Background(), cs,
					strings.TrimSpace(os.Getenv("MULTICA_LARK_HTTP_BASE_URL")),
					strings.TrimSpace(os.Getenv("MULTICA_LARK_CALLBACK_BASE_URL")),
					slog.Default())

				// Device-flow registration service: end-to-end install
				// pipeline that talks to accounts.feishu.cn (RFC 8628)
				// for the QR-scan handshake and then commits the
				// resulting Bot credentials + the installer's
				// lark_user_binding in one DB transaction. The optional
				// MULTICA_LARK_REGISTRATION_DOMAIN / _LARK_DOMAIN env
				// vars override the protocol hosts for staging / dev.
				regCfg := lark.RegistrationConfig{
					Domain:     strings.TrimSpace(os.Getenv("MULTICA_LARK_REGISTRATION_DOMAIN")),
					LarkDomain: strings.TrimSpace(os.Getenv("MULTICA_LARK_REGISTRATION_LARK_DOMAIN")),
				}
				regClient := lark.NewRegistrationClient(regCfg)
				regSvc, rerr := lark.NewRegistrationService(
					lark.RegistrationServiceConfig{Logger: slog.Default()},
					regClient,
					larkClient,
					queries,
					pool,
					installSvc,
					h.LarkBindingTokens,
				)
				if rerr != nil {
					slog.Error("lark: RegistrationService init failed; install disabled", "error", rerr)
				} else {
					// Publish lark_installation:created at row-commit time so the
					// connection badge refreshes on every workspace client, not just
					// the tab that polls the install status to success.
					regSvc.SetEventBus(bus)
					// In-flight bind sessions must be readable by every
					// replica: the dialog polls the status endpoint every
					// ~5s and any replica can receive that poll. With the
					// state in one process's memory, a poll routed
					// elsewhere 404'd and the dialog reported "session
					// lost" ~5s after the QR rendered (MUL-7340).
					//
					// Without Redis the service keeps its in-process
					// store. That is correct for local development and a
					// single replica, and wrong for a multi-replica deploy
					// — which is why this says so out loud instead of
					// failing quietly at the first status poll.
					if rdb != nil {
						regSvc.SetInstallSessionStore(lark.NewRedisInstallSessionStore(rdb))
					} else {
						slog.Warn("lark device-flow install: no Redis; bind sessions are per-process and will not survive a multi-replica deployment")
					}
					h.LarkRegistration = regSvc
					slog.Info("lark device-flow install enabled")
				}
			}
		}
	} else {
		logSecretboxGateDisabled("lark integration", "MULTICA_LARK_SECRET_KEY", err)
	}

	// WeChat iLink needs only an at-rest key; users authorize their bot by QR.
	if key, err := secretbox.LoadKey("MULTICA_WEIXIN_SECRET_KEY"); err == nil {
		box, boxErr := newSecretBox("MULTICA_WEIXIN_SECRET_KEY", key)
		if boxErr != nil {
			slog.Error("weixin: encryption setup failed", "error", boxErr)
		} else if install, installErr := weixin.NewInstallService(queries, pool, box); installErr != nil {
			slog.Error("weixin: install service setup failed", "error", installErr)
		} else {
			outbound := weixin.NewOutbound(queries, box, slog.Default())
			media := weixin.NewMediaResolver(nil, nil)
			if store != nil {
				media = weixin.NewMediaResolver(store, engine.NewDBMediaIntentLedger(queries))
				outbound.EnableFileDelivery(store)
				h.DeclareChannelFileDelivery(string(weixin.TypeWeixin))
			}
			channelRouter.Register(weixin.TypeWeixin, weixin.NewWeixinResolverSet(queries, pool, outbound, outbound.Typing, media))
			weixin.RegisterWeixin(channelRegistry, weixin.ChannelDeps{Queries: queries, Box: box, Logger: slog.Default(), Typing: outbound.Typing, Bus: bus})
			outbound.Register(bus)
			h.WeixinInstall, h.WeixinOutbound = install, outbound
			slog.Info("weixin integration enabled (QR login and long polling)")
		}
	} else {
		logSecretboxGateDisabled("weixin integration", "MULTICA_WEIXIN_SECRET_KEY", err)
	}

	// Personal remote MCP and CLI connections share a task-scoped gateway.
	if featureflags.ConnectedAppsEnabled(context.Background(), opts.FeatureFlags) {
		if appsKey, keyErr := secretbox.LoadKey("MULTICA_APPS_SECRET_KEY"); keyErr == nil {
			if box, boxErr := newSecretBox("MULTICA_APPS_SECRET_KEY", appsKey); boxErr == nil {
				base := serverConfig.PublicURL
				if base == "" {
					base = appURLFromEnv()
				}
				svc, err := connectedapps.New(connectedapps.Config{
					Queries: queries, TxStarter: pool, DB: pool, Bus: bus, SecretBox: box,
					TokenSecret: connectedapps.DeriveTokenSecret(appsKey), PublicBaseURL: base,
				})
				if err != nil {
					slog.Error("connected apps: initialization failed", "error", err)
				} else {
					svc.SetResumer(h)
					h.ConnectedApps = svc
					if h.TaskService != nil {
						h.TaskService.AppOverlay = svc
					}
				}
			} else {
				slog.Error("connected apps: encryption key unavailable", "error", boxErr)
			}
		} else {
			slog.Info("connected apps disabled: MULTICA_APPS_SECRET_KEY not configured")
		}
	}

	// VCS at-rest encryption: the box encrypts per-workspace access tokens and
	// webhook secrets for token-based providers (Forgejo / Gitea / GitLab).
	// Without it, connect/webhook handlers return 503 (so a misconfigured
	// self-host never stores plaintext secrets).
	if vcsKey, err := secretbox.LoadKey("MULTICA_VCS_SECRET_KEY"); err == nil {
		box, err := newSecretBox("MULTICA_VCS_SECRET_KEY", vcsKey)
		if err != nil {
			slog.Error("vcs: secretbox.New failed; vcs integration disabled", "error", err)
		} else {
			h.VCSSecretBox = box
			slog.Info("vcs integration enabled")
		}
	} else {
		logSecretboxGateDisabled("vcs integration", "MULTICA_VCS_SECRET_KEY", err)
	}

	// Plugin secrets use a dedicated deployment key. Keeping this separate from
	// VCS and channel secrets gives operators an isolated rotation and blast
	// radius; without it, saving a `secret` config field fails closed rather
	// than storing plaintext.
	if pluginKey, err := secretbox.LoadKey("MULTICA_PLUGIN_SECRET_KEY"); err == nil {
		box, err := secretbox.New(pluginKey)
		if err != nil {
			slog.Error("plugins: secretbox.New failed; Plugin secrets disabled", "error", err)
		} else if h.PluginService != nil {
			h.PluginService.Secrets = box
			// The same deployment key, kept raw as well. Sealing and signing
			// need different things from it: a secret config value is sealed
			// and later opened, while a hook signature must be REPRODUCED on
			// demand, which a box cannot do. Each installation's signing secret
			// is derived from this rather than stored, so no row holds a usable
			// one.
			h.PluginService.DeploymentKey = pluginKey
			h.PluginSurfaceTokens, err = handler.NewPluginSurfaceTokenBox(pluginKey)
			if err != nil {
				slog.Error("plugins: surface token key derivation failed; surfaces disabled", "error", err)
			}
			slog.Info("Plugin secret encryption enabled")
		}
	} else {
		logSecretboxGateDisabled("Plugin secrets", "MULTICA_PLUGIN_SECRET_KEY", err)
	}

	// Hook engine. Event-triggered hooks are dispatched off the bus onto a
	// worker pool: Bus.Publish runs listeners inline on the publishing request's
	// goroutine, so anything that dials a third-party endpoint from there would
	// put an outside server on the critical path of creating an issue.
	if h.PluginService != nil {
		h.PluginService.Callbacks = service.NewCallbackTokens()
		// Omitted rather than sent relative: a third-party hook server cannot
		// call a path-only URL, and a broken absolute URL is harder to diagnose
		// than an absent one.
		if baseURL := pluginActionBaseURL(serverConfig.PublicURL); baseURL != "" {
			h.PluginService.CallbackBaseURL = baseURL
		} else {
			slog.Warn("plugins: MULTICA_PLUGIN_API_URL and MULTICA_PUBLIC_URL are not set; hook callbacks will carry no callback_url")
		}
		// The flag reaches the event path only through the service: a worker has
		// no request to read it from.
		h.PluginService.FeatureFlags = h.FeatureFlags
		pluginEvents := service.NewPluginEventDispatcher(h.PluginService)
		service.SubscribePluginEvents(bus, pluginEvents)
	}

	if opts.HeartbeatScheduler != nil {
		h.HeartbeatScheduler = opts.HeartbeatScheduler
	}
	// Auth caches: PAT cache is shared between the regular Auth middleware,
	// the DaemonAuth fallback (mul_) path, and the revoke handler
	// (invalidate). DaemonTokenCache backs the DaemonAuth mdt_ path. Both
	// constructors return nil when rdb is nil — every consumer handles that
	// as "no cache, always hit DB".
	patCache := auth.NewPATCache(rdb)
	daemonTokenCache := auth.NewDaemonTokenCache(rdb)
	h.PATCache = patCache
	h.DaemonTokenCache = daemonTokenCache
	h.MembershipCache = auth.NewMembershipCache(rdb)

	// Empty-claim cache: lets the daemon poll path skip a Postgres
	// scan when a recent check confirmed the runtime had no queued
	// task. Returns nil when rdb is nil — TaskService treats that
	// as "no cache, always hit DB" (existing behavior).
	h.TaskService.EmptyClaim = service.NewEmptyClaimCache(rdb)
	// Stale-dispatch reclaim has a separate schedule because an empty queued
	// verdict cannot represent a claim response lost after commit. Missing or
	// failed Redis state keeps the historical PostgreSQL fallback.
	h.TaskService.ReclaimCheck = service.NewReclaimCheckCache(rdb)

	// Wire WS heartbeat after stores are finalized so the WS path uses the
	// same (possibly Redis-backed) stores as the HTTP path.
	daemonHub.SetHeartbeatHandler(h.HandleDaemonWSHeartbeat)
	// WS-first claim (MUL-4257): route daemon:rpc_request frames (e.g.
	// tasks.claim) through the same handlers as the HTTP endpoints.
	daemonHub.SetRPCHandler(h.DaemonRPCHandler)
	health := newServerHealth(pool)

	r := chi.NewRouter()

	// Global middleware
	r.Use(chimw.RequestID)
	r.Use(middleware.ClientMetadata)
	r.Use(middleware.RequestLogger)
	if opts.HTTPMetrics != nil {
		r.Use(opts.HTTPMetrics.Middleware)
	}
	r.Use(chimw.Recoverer)
	r.Use(h.PluginSurfaceHostBoundary)
	r.Use(middleware.ContentSecurityPolicy)

	// Share allowed origins with WebSocket origin checker.
	realtime.SetAllowedOrigins(origins)

	// Share the same trusted-proxy CIDRs (MULTICA_TRUSTED_PROXIES) so the
	// WebSocket origin check honors X-Forwarded-Host only from trusted proxies,
	// using one config source instead of a parallel one.
	realtime.SetTrustedProxies(serverConfig.TrustedProxies)

	r.Use(cors.Handler(cors.Options{
		AllowedOrigins:   origins,
		AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowedHeaders:   corsAllowedHeaders,
		ExposedHeaders:   corsExposedHeaders,
		AllowCredentials: true,
		// Seconds a browser may reuse a preflight result for the same
		// (origin, URL, method/headers). 7200 is Chromium's cap (Firefox caps
		// at 86400, WebKit at 600); anything shorter re-preflights URLs the
		// web app revisits every few minutes, e.g. 60s fallback polls.
		MaxAge: 7200,
	}))

	// Health / readiness checks
	r.Get("/health", health.liveHandler)
	r.Get("/readyz", health.readyHandler)
	r.Get("/healthz", health.readyHandler)

	// Realtime subsystem metrics — connection counts, slow-client evictions,
	// and per-event-type send QPS counters. Exposed as JSON so it can be
	// scraped by ops or surfaced in the admin UI without adding a Prometheus
	// dependency. See MUL-1138 (Phase 0).
	//
	// Access is restricted (MUL-1342): when REALTIME_METRICS_TOKEN is set,
	// callers must present it via Authorization: Bearer <token>. When the
	// env var is unset the handler only serves loopback callers so local
	// dev keeps working without exposing the metrics on a public listener.
	r.Get("/health/realtime", realtimeMetricsHandler(os.Getenv("REALTIME_METRICS_TOKEN")))

	// WebSocket
	mc := &membershipChecker{queries: queries, handler: h}
	hub.SetMembershipChecker(mc)
	pr := &patResolver{queries: queries, cache: patCache}
	slugResolver := realtime.SlugResolver(func(ctx context.Context, slug string) (string, error) {
		ws, err := queries.GetWorkspaceBySlug(ctx, slug)
		if err != nil {
			return "", err
		}
		return util.UUIDToString(ws.ID), nil
	})
	r.Get("/ws", func(w http.ResponseWriter, r *http.Request) {
		realtime.HandleWebSocket(hub, mc, pr, slugResolver, w, r)
	})

	// Capability-authenticated attachment download (MUL-5292). Public by
	// necessity: a native download (Electron's webContents.downloadURL, a
	// cross-site webview <img>) carries neither Authorization nor a session
	// cookie, so there is nothing here for middleware.Auth to read. The
	// short-lived, single-attachment signature in the query is the credential,
	// and it is only ever minted by the AUTHENTICATED GET
	// /api/attachments/{id} after that request's membership check passed.
	// The authenticated /api/attachments/{id}/download route below is
	// unchanged — this one is purely additive.
	r.Get("/api/attachments/{id}/signed-download", h.DownloadAttachmentWithCapability)

	// Avatar serving. Public for the same reason as the capability download
	// above: the auth cookie is SameSite=Strict, so an auth-gated URL cannot
	// be a native <img src> from Desktop / mobile webview or a split-origin
	// self-hosted web app. The HMAC signature in the path is the credential.
	// It covers the storage key, only image keys resolve, and the object must
	// be avatar-class — see server/internal/handler/avatar.go (MUL-5393 /
	// #6024).
	r.Get("/api/avatars/{sig}/*", h.ServeAvatar)
	// Fixed public pixel art. The workspace-specific suggestion is authenticated below.
	r.Get(handler.RobotAvatarPath+"{robotPNG}", handler.ServeRobotAvatar)

	// Hosted plugin documents are capability-authenticated and intentionally
	// outside the session middleware: the configured content origin must stay
	// cookie-free. The encrypted path token binds the installation, immutable
	// version, surface and one bridge challenge.
	r.Get("/plugin-surfaces/{token}", h.ServePluginSurface)

	// Auth (public) — per-IP rate limiting (IPv6 aggregated by /64).
	// When Redis is configured (or REDIS_URL is set), auth routes fail closed
	// with 503 if Redis is unavailable so an outage cannot disable brute-force
	// protection. When REDIS_URL is unset (single-node self-host or local dev),
	// fall back to a bounded in-memory per-IP limiter instead of a no-op.
	trustedProxies := middleware.ParseTrustedProxies(os.Getenv("RATE_LIMIT_TRUSTED_PROXIES"))
	redisConfigured := strings.TrimSpace(os.Getenv("REDIS_URL")) != ""
	if rdb == nil {
		if redisConfigured {
			slog.Error("auth rate limiting failing closed: REDIS_URL is set but Redis client is unavailable")
		} else {
			slog.Info("auth rate limiting using in-memory per-IP limiter: REDIS_URL not configured")
		}
	}
	authRateLimiter := func(limit int, window time.Duration) func(http.Handler) http.Handler {
		if rdb != nil {
			return middleware.RateLimitFailClosed(rdb, limit, window, trustedProxies)
		}
		if redisConfigured {
			return middleware.RateLimitFailClosed(nil, limit, window, trustedProxies)
		}
		return middleware.MemoryRateLimit(limit, window, trustedProxies)
	}
	authVerifyRL := authRateLimiter(envPositiveInt("RATE_LIMIT_AUTH_VERIFY", 20), time.Minute)
	// `multica login --remote` redeems its one-time code here (MUL-11130).
	// Public because the CLI has no credential yet; redeeming also needs the
	// PKCE verifier only that CLI holds.
	r.With(authVerifyRL).Post("/auth/cli-login", h.ExchangeCLILoginCode)
	r.Post("/auth/local", h.LocalLogin)

	// Public API
	r.Get("/api/config", h.GetConfig)
	// Webhook ingress for autopilots. Outside the authenticated group on
	// purpose: the bearer token in the URL path IS the credential. Workspace
	// context is derived from the trigger row, never from request headers.
	r.Post("/api/webhooks/autopilots/{token}", h.HandleAutopilotWebhook)
	// GitHub App webhook (no Multica auth — requests are authenticated via
	// HMAC-SHA256 signature in the handler) and post-install setup callback.
	r.Post("/api/webhooks/github", h.HandleGitHubWebhook)
	r.Get("/api/github/setup", h.GitHubSetupCallback)
	// VCS webhook for token-based providers (Forgejo / Gitea / GitLab). No Multica
	// auth — authenticated per-connection by the provider's signature scheme;
	// the connection id in the path selects the workspace, provider, and
	// decryption secret.
	r.Post("/api/webhooks/vcs/{connectionId}", h.HandleVCSWebhook)

	// Apps MCP gateway (MUL-8516). Outside the Auth group: a run presents its
	// task-scoped bearer token, verified by the gateway itself.
	r.Post("/api/apps/mcp", h.AppsGateway)
	r.Post("/api/apps/mcp/{app}", h.AppsRemoteGateway)
	// Native Lark/Feishu CLI app proxy (MUL-11014). Authenticated by the
	// task-scoped run token presented by the daemon's local auth sidecar.
	r.Post("/api/apps/lark/proxy", h.AppsLarkProxy)
	// The remote MCP OAuth callback authenticates the sealed state.
	r.Get("/api/apps/oauth/callback", h.AppsOAuthCallback)

	// Daemon API routes (require daemon token or valid user token)
	r.Route("/api/daemon", func(r chi.Router) {
		r.Use(middleware.DaemonAuth(queries, patCache, daemonTokenCache))
		r.Use(h.PersonalScope)

		r.Post("/register", h.DaemonRegister)
		r.Post("/deregister", h.DaemonDeregister)
		r.Post("/heartbeat", h.DaemonHeartbeat)
		r.Get("/ws", h.DaemonWebSocket)
		r.Get("/workspaces", h.ListDaemonWorkspaces)
		r.Get("/workspaces/{workspaceId}/repos", h.GetDaemonWorkspaceRepos)
		r.Get("/workspaces/{workspaceId}/runtime-profiles", h.DaemonListRuntimeProfiles)

		// Agent-triggered plugin hooks. The daemon's local MCP server calls
		// this when an agent picks one of its tools; the server makes the
		// signed request so the daemon never holds the signing secret.
		r.Post("/tasks/{id}/plugin-hooks", h.InvokeAgentPluginHook)
		// The broker asks for an mcp hook's credential at connection time, so
		// a secret never sits in a task record.
		r.Get("/tasks/{id}/plugin-mcp/{contributionId}/credential", h.ResolvePluginMCPCredential)

		r.Post("/runtimes/{runtimeId}/tasks/claim", h.ClaimTaskByRuntime)
		// Canonical machine-level batch claim (MUL-4257). `/claim` is a
		// transitional alias; the daemon coordinator targets the canonical
		// path.
		r.Post("/tasks/claim", h.ClaimTasksByRuntime)
		r.Post("/claim", h.ClaimTasksByRuntime)
		r.Post("/runtimes/{runtimeId}/tasks/{taskId}/prepare-lease", h.ExtendTaskPrepareLease)
		r.Post("/runtimes/{runtimeId}/tasks/{taskId}/skill-bundles/resolve", h.ResolveTaskSkillBundles)
		r.Get("/runtimes/{runtimeId}/tasks/pending", h.ListPendingTasksByRuntime)
		r.Post("/runtimes/{runtimeId}/update/{updateId}/result", h.ReportUpdateResult)
		r.Post("/runtimes/{runtimeId}/cli-tools", h.ReportDaemonCLITools)
		r.Post("/runtimes/{runtimeId}/models/{requestId}/result", h.ReportModelListResult)
		r.Post("/runtimes/{runtimeId}/local-skills/{requestId}/result", h.ReportLocalSkillListResult)
		r.Post("/runtimes/{runtimeId}/local-skills/import/{requestId}/result", h.ReportLocalSkillImportResult)
		r.Post("/runtimes/{runtimeId}/environment-commands/claim", h.ClaimEnvironmentCommands)
		r.Post("/runtimes/{runtimeId}/environment-commands/{commandId}/result", h.ReportEnvironmentCommandResult)

		r.Get("/tasks/{taskId}/status", h.GetTaskStatus)
		r.Post("/tasks/{taskId}/start", h.StartTask)
		r.Post("/tasks/{taskId}/supplements/claim", h.ClaimTaskSupplement)
		r.Post("/tasks/{taskId}/supplements/{commentId}/ack", h.AckTaskSupplement)
		r.Post("/tasks/{taskId}/wait-local-directory", h.MarkTaskWaitingLocalDirectory)
		r.Post("/tasks/{taskId}/progress", h.ReportTaskProgress)
		r.Post("/tasks/{taskId}/complete", h.CompleteTask)
		r.Post("/tasks/{taskId}/fail", h.FailTask)
		r.Post("/tasks/{taskId}/usage", h.ReportTaskUsage)
		r.Post("/tasks/{taskId}/environments", h.ReportTaskEnvironments)
		r.Post("/tasks/{taskId}/environment-configs", h.ReportTaskEnvironmentConfigs)
		r.Post("/tasks/{taskId}/context-receipt", h.ReportTaskContextReceipt)
		r.Post("/tasks/{taskId}/rate-limits", h.ReportTaskRateLimits)
		r.Post("/tasks/{taskId}/messages", h.ReportTaskMessages)
		r.Get("/tasks/{taskId}/messages", h.ListTaskMessages)
		r.Post("/tasks/{taskId}/cancel-ack", h.AckTaskCancelled)
		r.Post("/tasks/{taskId}/process-cleanup-confirmed", h.ConfirmTaskProcessCleanup)

		r.Post("/workspaces/{workspaceId}/issues/gc-check", h.BatchIssueGCCheck)
		r.Post("/workspaces/{workspaceId}/gc-check", h.BatchWorkspaceGCCheck)
		r.Post("/workspaces/{workspaceId}/github/repo-token", h.IssueDaemonGitHubRepoToken)
		r.Get("/issues/{issueId}/gc-check", h.GetIssueGCCheck)
		r.Get("/chat-sessions/{sessionId}/gc-check", h.GetChatSessionGCCheck)
		r.Get("/autopilot-runs/{runId}/gc-check", h.GetAutopilotRunGCCheck)
		r.Get("/tasks/{taskId}/gc-check", h.GetTaskGCCheck)

		r.Post("/runtimes/{runtimeId}/recover-orphans", h.RecoverOrphanedTasks)
		r.Post("/tasks/{taskId}/session", h.PinTaskSession)
	})

	// Public Multica MCP Gateway (Streamable HTTP JSON-RPC 2.0, MUL-10911)
	// and OAuth 2.1 Authorization Server (MUL-10948).
	// Accepts Bearer OAuth 2.1 access tokens (moa_) and personal access tokens
	// (mul_) — never cookies or mat_ task tokens — and dispatches solely to the
	// curated internal domain router below with X-Actor-Source: mcp stamped server-side.
	mcpPublicURL := strings.TrimRight(strings.TrimSpace(os.Getenv("MULTICA_PUBLIC_URL")), "/")
	mcpOAuthService := mcpoauth.New(mcpoauth.Config{
		Queries:      queries,
		Pool:         pool,
		AppURL:       appURLFromEnv(),
		PublicAPIURL: mcpPublicURL,
	})
	mcpOAuthDCRRL := middleware.RateLimit(rdb, envPositiveInt("RATE_LIMIT_MCP_OAUTH_DCR", 20), time.Hour, trustedProxies)
	r.Group(func(r chi.Router) {
		r.Use(mcpoauth.PublicCORS)
		r.Get("/.well-known/oauth-protected-resource", mcpOAuthService.HandleProtectedResourceMetadata)
		r.Get("/.well-known/oauth-protected-resource/*", mcpOAuthService.HandleProtectedResourceMetadata)
		r.Get("/.well-known/oauth-authorization-server", mcpOAuthService.HandleAuthorizationServerMetadata)
		r.Get("/.well-known/openid-configuration", mcpOAuthService.HandleAuthorizationServerMetadata)
		r.Options("/.well-known/oauth-protected-resource", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
		r.Options("/.well-known/oauth-protected-resource/*", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
		r.Options("/.well-known/oauth-authorization-server", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
		r.Options("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
		r.Get("/oauth/authorize", mcpOAuthService.HandleAuthorizeRedirect)
		r.With(mcpOAuthDCRRL).Post("/oauth/register", mcpOAuthService.HandleRegister)
		r.Options("/oauth/register", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
		r.Post("/oauth/token", mcpOAuthService.HandleToken)
		r.Options("/oauth/token", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
		r.Post("/oauth/revoke", mcpOAuthService.HandleRevoke)
		r.Options("/oauth/revoke", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	})

	mcpService := publicmcp.New(publicmcp.Config{
		Backend: newPublicMCPBackendRouter(h, queries),
		AppURL:  appURLFromEnv(),
		Queries: queries,
	})
	r.Group(func(r chi.Router) {
		r.Use(mcpoauth.PublicCORS)
		r.Use(middleware.MCPAuthWithPublicURL(queries, patCache, mcpPublicURL))
		r.Use(h.PersonalScope)
		r.Use(middleware.MCPRateLimit(rdb, envPositiveInt("RATE_LIMIT_PUBLIC_MCP", 120), time.Minute))
		r.Handle("/mcp", mcpService)
		r.Handle("/w/{slug}/mcp", mcpService)
		r.Handle("/api/mcp", mcpService)
		r.Handle("/api/w/{slug}/mcp", mcpService)
	})

	// Public Plugin Action API. This is the stable, globally versioned contract
	// exposed on the Plugin API origin. It accepts only mpi_/mpc_ bearer tokens;
	// browser sessions use the bridge group below and cannot cross this trust
	// boundary even when both hostnames route to the same Go service.
	r.Group(func(r chi.Router) {
		r.Use(middleware.PluginBearerOnly)
		r.Use(middleware.PluginRateLimit(rdb, envPositiveInt("RATE_LIMIT_PLUGIN_API", 120), time.Minute))
		r.Route(publicapiv1.BasePath, func(r chi.Router) {
			registerPluginActionRoutes(r, h)
			r.NotFound(publicapiv1.NotFound)
			r.MethodNotAllowed(publicapiv1.MethodNotAllowed)
		})
	})

	// Per-caller limit on every authenticated REST route below (MUL-11336).
	// Mounted on each group, so a route added to one is limited without more
	// configuration; TestAPIRateLimitCoversRESTRoutes holds that.
	apiRateLimitRedis := opts.APIRateLimitRedis
	if apiRateLimitRedis == nil {
		apiRateLimitRedis = rdb
	}
	apiRateLimiter := newAPIRateLimiter(apiRateLimitConfigFromEnv(trustedProxies), apiRateLimitRedis, queries, opts.BusinessMetrics)

	// Browser-session relay for sandboxed plugin surfaces. The iframe talks to
	// the host over MessagePort; the host calls this internal route with the
	// signed-in user's session and the installation header. Keeping it outside
	// /v1 prevents the Public API from accepting session cookies.
	r.Group(func(r chi.Router) {
		r.Use(apiRateLimiter.AuthFailures)
		r.Use(middleware.Auth(queries, patCache, cfSigner))
		r.Use(apiRateLimiter.Middleware)
		r.Use(h.PersonalScope)
		r.Route(pluginBridgePrefix, func(r chi.Router) {
			registerPluginActionRoutes(r, h)
			// ui / manual only. `event` is dispatched by the host off the event
			// bus; `agent` arrives over MCP rather than this HTTP endpoint.
			r.Post("/hooks/{key}", h.InvokePluginHook)
		})
	})

	r.Group(func(r chi.Router) {
		r.Use(apiRateLimiter.AuthFailures)
		r.Use(middleware.Auth(queries, patCache, cfSigner))
		r.Use(apiRateLimiter.Middleware)
		r.Use(h.PersonalScope)
		r.Use(middleware.RefreshCloudFrontCookies(cfSigner))

		// Plugin Action API. Called by the HOST PAGE on the signed-in user's
		// session after a surface asks for something over the postMessage
		// bridge — the iframe holds no credential and never reaches these
		// directly. Which installation is speaking arrives in a header the
		// host sets; the workspace is derived from that installation rather
		// than trusted from the client, and membership is then checked
		// against it. Sits in the user-scoped group for that reason: there is
		// no workspace in the path to gate on.
		// --- User-scoped routes (no workspace context required) ---
		r.Get("/api/me", h.GetMe)
		r.With(handler.RequireHumanActor).Post("/api/me/local-folder", h.LocalFolder)
		// A task token authenticates as its runtime owner whoever triggered
		// the run. The profile is who the person is, so changing it needs that
		// owner behind the run (RequireSelf) or a human credential; the other
		// account records follow the person who started a run of their own
		// agent (RequireTrigger).
		r.With(h.RequireSelf).Patch("/api/me", h.UpdateMe)
		r.With(handler.RequireHumanActor).Get("/api/me/github/connect", h.MyGitHubConnect)
		r.With(handler.RequireHumanActor).Delete("/api/me/github", h.DisconnectMyGitHub)
		// Credential minting is human-only (MUL-8154): an agent task token
		// (mat_) authenticates as its owner, so
		// without this guard a prompt-injected agent could trade its scoped,
		// short-lived credential for a 30-day session JWT.
		r.With(handler.RequireHumanActor).Post("/api/cli-token", h.IssueCliToken)
		// The browser half of `multica login --remote`: mints the one-time
		// code the user pastes into the CLI (MUL-11130). Same human-only rule.
		r.With(handler.RequireHumanActor, authVerifyRL).Post("/api/cli-login-code", h.CreateCLILoginCode)
		// Sliding session renewal for clients that hold the session as a
		// string (Desktop, mobile). Browsers get theirs re-issued inline by
		// middleware.Auth and never call this (MUL-7436).
		r.Post("/api/auth/refresh", h.RefreshSession)
		r.Post("/api/upload-file", h.UploadFile)

		// Note (MUL-4309): the generic OpenAI-compatible passthrough endpoints
		// (POST /api/llm/v1/chat/completions[/stream]) were intentionally
		// removed. Exposing a general LLM proxy backed by the deployment's own
		// key let any logged-in user run arbitrary completions on our dime.
		// LLM access is now server-internal only (see pkg/llm); anything the
		// web/client needs must go through a purpose-built business endpoint
		// that fixes the prompt/model server-side (e.g. chat title generation).

		// Attachment download — user-scoped (auth-only), NOT
		// workspace-scoped. The handler self-resolves the workspace
		// from the attachment row and enforces membership inside, so
		// this route is callable as a native browser <img>/<video>
		// src that cannot attach X-Workspace-Slug / X-Workspace-ID
		// headers. Persisting `/api/attachments/<id>/download` into
		// comment markdown depends on this — see MUL-3130. The
		// metadata / delete endpoints below stay workspace-scoped
		// because they are JSON-API consumers that always have
		// workspace context.
		r.Get("/api/attachments/{id}/download", h.DownloadAttachment)
		// Same access shape as /download, for grid tiles' native <img> src.
		r.Get("/api/attachments/{id}/thumbnail", h.GetAttachmentThumbnail)
		// The original of a thumbnailed image, for copying it from a tile.
		r.Get("/api/attachments/{id}/original", h.GetAttachmentOriginal)
		// Markdown links may point to an attachment in a different workspace.
		// Resolve that workspace from the row and check membership before minting
		// a fresh URL; the workspace-scoped metadata route stays unchanged.
		r.Get("/api/attachments/{id}/download-metadata", h.GetAttachmentForDownload)

		r.Route("/api/workspaces", func(r chi.Router) {
			r.Get("/", h.ListWorkspaces)
			r.Route("/{id}", func(r chi.Router) {
				// Member-level access
				r.Group(func(r chi.Router) {
					r.Use(middleware.RequireWorkspaceMemberFromURL(queries, "id"))
					r.Get("/", h.GetWorkspace)
					r.Get("/members", h.ListMembersWithUser)
					// Listing GitHub installations is member-visible so the
					// integrations tab no longer renders blank for non-admins;
					// the handler strips the management handle and adds a
					// can_manage hint so the UI can gate connect/disconnect.
					r.Get("/github/installations", h.ListGitHubInstallations)
					// VCS connections (Forgejo / Gitea / GitLab) — member-visible
					// for the same reason as GitHub installations; connect /
					// disconnect are admin-gated in the group below.
					r.Get("/vcs/connections", h.ListVCSConnections)
					// Custom runtime profiles — listing/reading is member-visible
					// (the Runtime page renders for everyone; create/edit/delete
					// are admin-gated below).
					r.Get("/runtime-profiles", h.ListRuntimeProfiles)
					r.Get("/runtime-profiles/{profileId}", h.GetRuntimeProfile)
					// The workspace MCP library — member-visible so an agent
					// owner can see what is available to add to their agent.
					// The payload is names and transports only; the stored
					// entries are write-only.
					r.Get("/mcp-servers", h.ListWorkspaceMcpServers)
					// Installed Plugins are member-visible so a member can
					// see what is mounted in their workspace and which scopes
					// it holds; install / configure / remove stay admin-only.
					r.Get("/plugins", h.ListPlugins)
					// One short-lived hosted surface launch. Member-visible
					// because opening an issue is what asks for it; executable
					// bytes stay off the authenticated app/API origin.
					r.Get("/plugins/{installationId}/surfaces/{surfaceKey}/launch", h.GetPluginSurfaceLaunch)
				})
				// Admin-level access
				r.Group(func(r chi.Router) {
					r.Use(middleware.RequireWorkspaceRoleFromURL(queries, "id", "owner", "admin"))
					// Workspace settings, the shared MCP library and runtime
					// profiles decide what every agent runs, so only a human
					// changes them: a run of an admin's own agent may be
					// steered by the content it works on.
					r.With(handler.RequireHumanActor).Put("/", h.UpdateWorkspace)
					r.With(handler.RequireHumanActor).Patch("/", h.UpdateWorkspace)
					// Curating the shared MCP library is an admin action.
					// Creating an entry binds it to no agent; an agent owner
					// adds it to their own agent through the agent routes.
					r.With(handler.RequireHumanActor).Post("/mcp-servers", h.CreateWorkspaceMcpServer)
					r.With(handler.RequireHumanActor).Put("/mcp-servers/{serverId}", h.UpdateWorkspaceMcpServer)
					r.With(handler.RequireHumanActor).Delete("/mcp-servers/{serverId}", h.DeleteWorkspaceMcpServer)
					// Custom runtime profile mutations (admin-only).
					r.With(handler.RequireHumanActor).Post("/runtime-profiles", h.CreateRuntimeProfile)
					r.With(handler.RequireHumanActor).Patch("/runtime-profiles/{profileId}", h.UpdateRuntimeProfile)
					r.With(handler.RequireHumanActor).Put("/runtime-profiles/{profileId}", h.UpdateRuntimeProfile)
					r.With(handler.RequireHumanActor).Delete("/runtime-profiles/{profileId}", h.DeleteRuntimeProfile)
					// Publishing. The author uploads an artifact bundle and we
					// store it; a version is immutable once published, so
					// there is no update route here by design.
					r.Get("/plugins/packages", h.ListPluginPackages)
					// A run keeps the role of the people behind it, but
					// plugin consent also requires a human credential.
					r.With(handler.RequireHumanActor).Post("/plugins/packages", h.PublishPluginPackage)
					r.With(handler.RequireHumanActor).Post("/plugins/packages/local", h.PublishLocalPluginPackage)
					r.With(handler.RequireHumanActor).Delete("/plugins/packages/{packageId}", h.DeletePluginPackage)
					// Installing a Plugin is two steps on purpose: preview
					// reads the published version's manifest and returns the
					// scope list without writing anything, so the consent
					// screen has something to show before an installation
					// exists. Both steps name the same version id, which is
					// what makes the approved manifest and the running code
					// the same artifact.
					r.With(handler.RequireHumanActor).Post("/plugins/preview", h.PreviewPlugin)
					r.With(handler.RequireHumanActor).Post("/plugins", h.InstallPlugin)
					r.Get("/plugins/{installationId}/invocations", h.ListPluginInvocations)
					r.With(handler.RequireHumanActor).Post("/plugins/{installationId}/token", h.RotatePluginToken)
					r.With(handler.RequireHumanActor).Delete("/plugins/{installationId}/token", h.RevokePluginToken)
					// mcp-transport approval. Discovery adopts nothing; the PUT
					// is the grant, and it pins the tools by schema digest.
					r.Get("/plugins/{installationId}/mcp/{hookKey}/tools", h.ListPluginMCPTools)
					r.With(handler.RequireHumanActor).Put("/plugins/{installationId}/mcp/{hookKey}/tools", h.ApprovePluginMCPTools)
					r.With(handler.RequireHumanActor).Put("/plugins/{installationId}/config", h.ConfigurePlugin)
					r.With(handler.RequireHumanActor).Post("/plugins/{installationId}/enable", h.EnablePlugin)
					r.With(handler.RequireHumanActor).Post("/plugins/{installationId}/disable", h.DisablePlugin)
					r.With(handler.RequireHumanActor).Delete("/plugins/{installationId}", h.UninstallPlugin)
				})
				// GitHub integration — connect / disconnect remain admin-only;
				// the read-only list endpoint lives in the member-level group
				// above so non-admins can see the workspace's connection state.
				r.Group(func(r chi.Router) {
					r.Use(middleware.RequireWorkspaceRoleFromURL(queries, "id", "owner", "admin"))
					// Connecting a code host hands the workspace its credentials
					// and webhooks; only a human does that.
					r.Use(handler.RequireHumanActor)
					r.Get("/github/connect", h.GitHubConnect)
					r.Get("/github/installations/{installationId}/repositories", h.ListGitHubInstallationRepositories)
					r.Delete("/github/installations/{installationId}", h.DeleteGitHubInstallation)
					// VCS connect / disconnect / webhook regeneration (admin-only).
					r.Post("/vcs/connections", h.ConnectVCS)
					r.Post("/vcs/connections/{connectionId}/rotate-webhook", h.RotateVCSConnectionWebhook)
					r.Delete("/vcs/connections/{connectionId}", h.DeleteVCSConnection)
				})

				// Chat-platform bots are installed, bound and
				// revoked by people in the browser; agent runs never manage them.
				//
				// Lark integration. Every endpoint here only requires
				// workspace membership at the router; the real authorization
				// is per-agent and enforced inside each handler via
				// canManageAgent (agent owner OR workspace owner/admin), so an
				// agent's owner can bind/manage their own agent's Bot without
				// being a workspace admin (MUL-4213). The router can't make
				// that call itself: begin identifies the agent by an
				// `agent_id` query param and revoke by an installation id,
				// neither of which is a URL param the role middleware sees.
				//   - Listing stays member-visible (same rationale as GitHub:
				//     the Integrations tab must render for non-admins so they
				//     see "wired up by whom").
				//   - Begin / status / revoke each load the target agent and
				//     run canManageAgent (status gates on the session
				//     initiator or an admin) before doing anything.
				r.Group(func(r chi.Router) {
					r.Use(middleware.RequireWorkspaceMemberFromURL(queries, "id"))
					r.Use(handler.RequireHumanActor)
					r.Get("/lark/installations", h.ListLarkInstallations)
					r.Delete("/lark/installations/{installationId}", h.RevokeLarkInstallation)
					// Device-flow scan-to-install. Begin opens a new
					// registration session against Lark and returns
					// the QR-code URL; the frontend dialog then polls
					// /install/{sessionId}/status until success or
					// terminal failure.
					r.Post("/lark/install/begin", h.BeginLarkInstall)
					r.Get("/lark/install/{sessionId}/status", h.GetLarkInstallStatus)
				})

				r.Group(func(r chi.Router) {
					r.Use(middleware.RequireWorkspaceMemberFromURL(queries, "id"))
					r.Use(handler.RequireHumanActor)
					r.Get("/weixin/installations", h.ListWeixinInstallations)
					r.Post("/weixin/logins", h.BeginWeixinLogin)
					r.Post("/weixin/logins/{loginId}/poll", h.PollWeixinLogin)
					r.Delete("/weixin/logins/{loginId}", h.CancelWeixinLogin)
					r.Delete("/weixin/installations/{installationId}", h.RevokeWeixinInstallation)
				})

			})
		})

		// Binding redemption ties a chat-platform account to the caller, so only
		// the person may redeem; an agent run would bind it to its runtime owner.
		//
		// Lark binding-token redemption. NOT workspace-scoped because
		// the redeemer hits this BEFORE they have any workspace
		// context — the redemption itself is what mints their
		// lark_user_binding row. Identity comes from the session;
		// the token only proves "this open_id requested binding," and
		// is combined with the logged-in user to create the mapping.
		r.With(handler.RequireHumanActor).Post("/api/lark/binding/redeem", h.RedeemLarkBindingToken)

		// PAT management is human-only (MUL-8154): a machine credential must
		// not mint a non-expiring PAT, enumerate the owner's PATs, or revoke
		// them. /current/renew already accepts only mul_ PATs, which are human
		// credentials, so the group-wide guard does not change its behavior.
		r.Route("/api/tokens", func(r chi.Router) {
			r.Use(handler.RequireHumanActor)
			r.Get("/", h.ListPersonalAccessTokens)
			r.Post("/", h.CreatePersonalAccessToken)
			r.Post("/current/renew", h.RenewCurrentPersonalAccessToken)
			r.Delete("/{id}", h.RevokePersonalAccessToken)
		})

		// Public MCP OAuth 2.1 consent & grant management is human-only:
		// machine credentials (agents, PATs with X-Actor-Source, MCP tokens)
		// must never approve OAuth clients or list/revoke a user's grants.
		r.Route("/api/oauth/mcp", func(r chi.Router) {
			r.Use(handler.RequireHumanActor)
			r.Get("/client", mcpOAuthService.HandleGetClientInfo)
			r.Post("/authorize", mcpOAuthService.HandleAuthorize)
			r.Get("/grants", mcpOAuthService.HandleListGrants)
			r.Delete("/grants/{id}", mcpOAuthService.HandleRevokeGrant)
		})

		// --- Workspace-scoped routes (all require workspace membership) ---
		r.Group(func(r chi.Router) {
			r.Use(middleware.RequireWorkspaceMember(queries))

			// Assignee frequency
			r.Get("/api/assignee-frequency", h.GetAssigneeFrequency)

			// External Multica MCP call logs (member's own invocations in this workspace, MUL-10961).
			r.With(handler.RequireHumanActor).Get("/api/mcp/logs", h.ListMCPCallLogs)

			// Local search index sync for Web/Desktop (MUL-7754). Human clients
			// only: agents search through /api/issues/search.
			r.Route("/api/search-index", func(r chi.Router) {
				r.Use(handler.RequireHumanActor)
				r.Use(h.RequireLocalSearchIndex)
				r.Get("/manifest", h.GetSearchIndexManifest)
				r.Get("/snapshot", h.GetSearchIndexSnapshot)
				r.Post("/changes", h.ListSearchIndexChanges)
			})

			// Issues
			r.Route("/api/issues", func(r chi.Router) {
				r.Post("/table/groups", h.ListIssueTableGroups)
				r.Post("/table/rows", h.ListIssueTableRows)
				r.Post("/table/facets", h.ListIssueTableFacets)
				r.Get("/search", h.SearchIssues)
				r.Get("/child-progress", h.ChildIssueProgress)
				r.Get("/pull-requests", h.ListIssuePullRequestSummaries)
				r.Get("/children", h.ListChildrenByParents)
				r.Get("/grouped", h.ListGroupedIssues)
				// The caller's issues with an agent result they have not seen
				// yet; backs the sidebar's unread dot.
				r.Get("/unread", h.ListIssueUnread)
				r.Get("/", h.ListIssues)
				// POST twin of GET /api/issues for oversized filter sets
				// (agents-working ids facet) — see QueryIssues.
				r.Post("/query", h.QueryIssues)
				r.Post("/", h.CreateIssue)
				r.Post("/quick-create", h.QuickCreateIssue)
				r.Post("/preview-trigger", h.PreviewIssueTrigger)
				r.Post("/batch-update", h.BatchUpdateIssues)
				r.Post("/batch-delete", h.BatchDeleteIssues)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetIssue)
					r.Put("/", h.UpdateIssue)
					r.Post("/description/edits", h.EditIssueDescription)
					r.Post("/move", h.MoveIssue)
					r.Delete("/", h.DeleteIssue)
					r.Post("/comments/trigger-preview", h.PreviewCommentTriggers)
					r.Post("/comments", h.CreateComment)
					r.Get("/comments/idempotent", h.LookupIdempotentComment)
					r.Get("/comments", h.ListComments)
					r.Get("/pinned-comments", h.ListPinnedComments)
					r.Get("/timeline", h.ListTimeline)
					r.Get("/workflow-handoff", h.PreviewWorkflowHandoff)
					r.Get("/subscription", h.ListIssueSubscribers)
					r.Post("/subscribe", h.SubscribeToIssue)
					r.Post("/unsubscribe", h.UnsubscribeFromIssue)
					r.Post("/unsubscribe/subtree", h.UnsubscribeFromIssueSubtree)
					r.Post("/unsubscribe/undo", h.UndoUnsubscribeFromIssue)
					r.Post("/read", h.MarkIssueRead)
					r.Post("/unread", h.MarkIssueUnread)
					r.Get("/wakeups", h.ListIssueWakeups)
					r.Post("/wakeups", h.CreateIssueWakeup)
					r.Put("/wakeups/{wakeupID}", h.CreateIssueWakeup)
					r.Post("/wakeups/{wakeupID}/disable", h.DisableIssueWakeup)
					r.Post("/wakeups/{wakeupID}/enable", h.EnableIssueWakeup)
					r.Patch("/wakeups/{wakeupID}/instruction", h.EditIssueWakeupInstruction)
					r.Delete("/wakeups/{wakeupID}", h.DeleteIssueWakeup)
					r.Post("/wakeups/{wakeupID}/trigger", h.TriggerIssueWakeup)
					r.Post("/wakeups/{wakeupID}/checkin", h.CheckInIssueWakeup)
					r.Get("/wakeups/{wakeupID}/runs", h.ListIssueWakeupRuns)
					r.Get("/system-wakeups", h.ListIssueSystemWakeups)
					r.Put("/system-wakeups/{rule}", h.UpdateIssueSystemWakeup)
					r.Get("/active-task", h.GetActiveTaskForIssue)
					r.Post("/tasks/{taskId}/cancel", h.CancelTask)
					r.With(handler.RequireHumanActor).Post("/tasks/{taskId}/supplements", h.CreateTaskSupplement)
					r.With(handler.RequireHumanActor).Post("/tasks/{taskId}/supplements/{commentId}/retry", h.RetryTaskSupplement)
					r.Post("/rerun", h.RerunIssue)
					r.Post("/quick-actions/{quickActionId}/run", h.RunQuickAction)
					r.Post("/quick-actions/{quickActionId}/render", h.RenderQuickAction)
					r.Get("/task-runs", h.ListTasksByIssue)
					r.Get("/usage", h.GetIssueUsage)
					r.Get("/attachments", h.ListAttachments)
					r.Get("/children", h.ListChildIssues)
					r.Get("/duplicates", h.ListIssueDuplicates)
					r.Get("/labels", h.ListLabelsForIssue)
					r.Post("/labels", h.AttachLabel)
					r.Delete("/labels/{labelId}", h.DetachLabel)
					r.Get("/metadata", h.ListIssueMetadata)
					r.Put("/metadata/{key}", h.SetIssueMetadataKey)
					r.Delete("/metadata/{key}", h.DeleteIssueMetadataKey)
					r.Put("/properties/{propertyId}", h.SetIssueProperty)
					r.Delete("/properties/{propertyId}", h.DeleteIssueProperty)
					r.Get("/environments", h.ListIssueEnvironments)
					r.With(handler.RequireHumanActor).Post("/environments/start", h.StartIssueEnvironment)
					r.With(handler.RequireHumanActor).Post("/environments/{environmentId}/stop", h.StopIssueEnvironment)
					r.With(handler.RequireHumanActor).Post("/environments/{environmentId}/restart", h.RestartIssueEnvironment)
					r.Post("/environments/{environmentId}/logs", h.ReadIssueEnvironmentLogs)
					r.Get("/environment-commands/{commandId}", h.GetIssueEnvironmentCommand)
					r.Get("/pull-requests", h.ListPullRequestsForIssue)
					r.Post("/pull-requests", h.LinkIssuePullRequest)
					r.Delete("/pull-requests/{prId}", h.UnlinkIssuePullRequest)
					r.Put("/pr-auto-complete", h.SetIssuePRAutoComplete)
				})
			})

			// Task messages (user-facing, not daemon auth)
			r.Get("/api/tasks/{taskId}/messages", h.ListTaskMessagesByUser)
			r.With(handler.RequireHumanActor).Delete("/api/tasks/{taskId}/messages", h.PurgeTaskTranscript)
			r.Get("/api/tasks/{taskId}/context-receipt", h.GetTaskContextReceipt)
			r.Get("/api/tasks/{taskId}/usage", h.GetTaskUsageByUser)
			r.With(handler.RequireHumanActor).Post("/api/tasks/{taskId}/retry-source-context", h.RetrySourceContextQuickCreate)

			// Issue quick actions (definitions; running one lives under
			// /api/issues/{id}/quick-actions/{quickActionId}/run)
			r.Route("/api/quick-actions", func(r chi.Router) {
				r.Get("/", h.ListQuickActions)
				r.Post("/", h.CreateQuickAction)
				r.Route("/{id}", func(r chi.Router) {
					r.Patch("/", h.UpdateQuickAction)
					r.Delete("/", h.DeleteQuickAction)
				})
			})

			// Custom issue properties (definitions; values live under /api/issues/{id}/properties)
			r.Route("/api/properties", func(r chi.Router) {
				r.Get("/", h.ListProperties)
				r.Post("/", h.CreateProperty)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetProperty)
					r.Patch("/", h.UpdateProperty)
				})
			})

			// Labels
			r.Route("/api/labels", func(r chi.Router) {
				r.Get("/", h.ListLabels)
				r.Post("/", h.CreateLabel)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetLabel)
					r.Put("/", h.UpdateLabel)
					r.Delete("/", h.DeleteLabel)
				})
			})

			// Issue status catalog (MUL-6243). Reads are open to any member —
			// every client needs the catalog to render a status. Writes are
			// gated to workspace owner/admin inside the handlers.
			r.Route("/api/issue-statuses", func(r chi.Router) {
				r.Get("/", h.ListIssueStatuses)
				r.Post("/", h.CreateIssueStatus)
				r.Patch("/reorder", h.ReorderIssueStatuses)
				r.Route("/{id}", func(r chi.Router) {
					r.Patch("/", h.UpdateIssueStatus)
					r.Delete("/", h.ArchiveIssueStatus)
				})
			})

			// Project workflows (MUL-7420). Reads and creates are open to any
			// member; edits and deletes are gated inside the handlers to the
			// workflow's owner and workspace owners/admins (MUL-8120), and
			// switching a project's workflow to admins and the project's lead.
			r.Route("/api/issue-workflows", func(r chi.Router) {
				r.Get("/", h.ListIssueWorkflows)
				r.Post("/", h.CreateIssueWorkflow)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetIssueWorkflow)
					r.Patch("/", h.UpdateIssueWorkflow)
					r.Delete("/", h.DeleteIssueWorkflow)
					r.Put("/handoffs/{status}", h.SetIssueWorkflowHandoff)
					r.Post("/brief", h.PreviewIssueWorkflowBrief)
				})
			})

			// Commercial (server/ee) workspace routes; none in an open-source build.
			extension.MountWorkspaceRoutes(r, h)

			// Docs (PreferTrigger lets a run of someone's own agent access that
			// person's private docs when requested; other runs see workspace docs only).
			r.Route("/api/docs", func(r chi.Router) {
				r.Use(h.PreferTrigger)
				r.Get("/", h.ListDocTree)
				r.Post("/", h.CreateDoc)
				r.Get("/search", h.SearchDocs)
				r.Post("/reorder", h.ReorderDocTree)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetDoc)
					r.Patch("/", h.UpdateDoc)
					r.Post("/edits", h.EditDoc)
					r.With(handler.RequireHumanActor).Delete("/", h.DeleteDoc)
					r.Post("/move", h.MoveDoc)
					r.Get("/versions", h.ListDocVersions)
					r.Get("/versions/{number}", h.GetDocVersion)
					r.Get("/task-runs", h.ListDocTaskRuns)
					r.Route("/comments", func(r chi.Router) {
						r.Get("/", h.ListDocComments)
						// Agents reply in discussions; the rest stays with people.
						r.Post("/", h.CreateDocComment)
						r.Group(func(r chi.Router) {
							r.Use(handler.RequireHumanActor)
							r.Post("/{docCommentId}/resolve", h.ResolveDocComment)
							r.Post("/{docCommentId}/reopen", h.ReopenDocComment)
							r.Delete("/{docCommentId}", h.DeleteDocComment)
						})
					})
				})
			})
			r.Route("/api/doc-folders", func(r chi.Router) {
				r.Use(h.PreferTrigger)
				r.Post("/", h.CreateDocFolder)
				r.Route("/{id}", func(r chi.Router) {
					r.Patch("/", h.UpdateDocFolder)
					r.With(handler.RequireHumanActor).Delete("/", h.DeleteDocFolder)
					r.Post("/move", h.MoveDocFolder)
				})
			})

			// Projects
			r.Route("/api/projects", func(r chi.Router) {
				r.Get("/search", h.SearchProjects)
				// Workspace owner only: every private project, joined or not.
				// Human-only: a machine credential carries its owner's user
				// id and must not use the owner's way into private projects.
				r.Get("/", h.ListProjects)
				r.Post("/", h.CreateProject)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetProject)
					r.Get("/progress", h.GetProjectProgress)
					r.Get("/activity", h.ListProjectActivity)
					r.Put("/", h.UpdateProject)
					r.Delete("/", h.DeleteProject)
					r.Post("/archive", h.ArchiveProject)
					r.Post("/restore", h.RestoreProject)
					r.Post("/workflow", h.SetProjectWorkflow)
					r.Get("/resources", h.ListProjectResources)
					r.Post("/resources", h.CreateProjectResource)
					r.Put("/resources/{resourceId}", h.UpdateProjectResource)
					r.Delete("/resources/{resourceId}", h.DeleteProjectResource)
				})
			})

			// Squads
			r.Route("/api/squads", func(r chi.Router) {
				r.Get("/", h.ListSquads)
				r.Post("/", h.CreateSquad)
				// The squads behind the caller's "my agents" relation; backs
				// that filter on client-filtered surfaces.
				r.Get("/involved", h.ListInvolvedSquadIDs)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetSquad)
					r.Put("/", h.UpdateSquad)
					r.Delete("/", h.DeleteSquad)
					r.Get("/members", h.ListSquadMembers)
					r.Get("/members/status", h.ListSquadMemberStatus)
					r.Get("/briefs", h.ListSquadBriefs)
					r.Post("/members", h.AddSquadMember)
					r.Delete("/members", h.RemoveSquadMember)
					r.Patch("/members/role", h.UpdateSquadMemberRole)
				})
			})

			// Squad leader evaluation (writes to activity_log)
			r.Post("/api/issues/{id}/squad-evaluated", h.RecordSquadLeaderEvaluation)

			// Autopilots
			r.Route("/api/autopilots", func(r chi.Router) {
				r.Get("/", h.ListAutopilots)
				r.Post("/", h.CreateAutopilot)
				r.Get("/cron-preview", h.CronPreview)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetAutopilot)
					r.Patch("/", h.UpdateAutopilot)
					r.Delete("/", h.DeleteAutopilot)
					r.Post("/trigger", h.TriggerAutopilot)
					r.Get("/runs", h.ListAutopilotRuns)
					r.Get("/runs/{runId}", h.GetAutopilotRun)
					r.Get("/deliveries", h.ListAutopilotDeliveries)
					r.Get("/deliveries/{deliveryId}", h.GetAutopilotDelivery)
					r.Post("/deliveries/{deliveryId}/replay", h.ReplayAutopilotDelivery)
					r.Post("/triggers", h.CreateAutopilotTrigger)
					r.Route("/triggers/{triggerId}", func(r chi.Router) {
						r.Patch("/", h.UpdateAutopilotTrigger)
						r.Delete("/", h.DeleteAutopilotTrigger)
						r.Post("/rotate-webhook-token", h.RotateAutopilotTriggerWebhookToken)
						r.Put("/signing-secret", h.SetAutopilotTriggerSigningSecret)
					})
				})
			})

			// Pins
			r.Route("/api/pins", func(r chi.Router) {
				r.Use(h.RequireTrigger)
				r.Get("/", h.ListPins)
				r.Post("/", h.CreatePin)
				r.Put("/reorder", h.ReorderPins)
				r.Delete("/{itemType}/{itemId}", h.DeletePin)
			})

			// Saved issue views (MUL-4796). A run of someone's own agent reads
			// and manages that person's views (PreferTrigger); other runs see
			// shared views only.
			r.With(h.RequireTrigger).Get("/api/issue-view-preferences", h.GetIssueViewPreference)
			r.With(h.RequireTrigger).Put("/api/issue-view-preferences", h.PutIssueViewPreference)
			r.Route("/api/issue-views", func(r chi.Router) {
				r.Use(h.PreferTrigger)
				r.Get("/", h.ListIssueViews)
				r.With(h.RequireTrigger).Post("/", h.CreateIssueView)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetIssueViewByID)
					r.Get("/issues", h.ListIssueViewIssues)
					r.Patch("/", h.UpdateIssueView)
					r.Delete("/", h.DeleteIssueView)
				})
			})

			// Attachments
			r.Get("/api/attachments/{id}", h.GetAttachmentByID)
			// /api/attachments/{id}/download is registered in the
			// outer Auth-only group above so it can be loaded as a
			// native <img>/<video> src without workspace headers
			// (MUL-3130). The handler self-resolves the workspace
			// from the attachment row.
			r.Get("/api/attachments/{id}/content", h.GetAttachmentContent)
			r.Get("/api/attachments/{id}/preview-binary", h.GetAttachmentBinaryPreview)
			r.Delete("/api/attachments/{id}", h.DeleteAttachment)

			// Comments
			r.Route("/api/comments/{commentId}", func(r chi.Router) {
				r.With(handler.RequireHumanActor).Get("/sub-issue-preview", h.PreviewCommentSubIssue)
				r.With(handler.RequireHumanActor).Post("/sub-issues", h.CreateCommentSubIssue)
				r.Put("/", h.UpdateComment)
				r.Delete("/", h.DeleteComment)
				// Same handler under a path servers from before #8296 do not
				// route. Clients that promise "replies are kept" call this one,
				// so a request that reaches an older server — mid-rollout, after
				// a rollback, or self-hosted — fails instead of deleting the
				// replies with the comment.
				r.Delete("/keep-replies", h.DeleteComment)
				r.Post("/resolve", h.ResolveComment)
				r.Delete("/resolve", h.UnresolveComment)
				r.Post("/pin", h.PinComment)
				// Agent questions (MUL-7067): a member answers the card.
				r.With(handler.RequireHumanActor).Post("/question-answer", h.AnswerCommentQuestion)
				r.Delete("/pin", h.UnpinComment)
			})

			// Agents
			r.Get("/api/agent-avatars/suggestion", h.SuggestAgentAvatar)
			r.Route("/api/agents", func(r chi.Router) {
				r.Get("/", h.ListAgents)
				r.Post("/", h.CreateAgent)
				// The workspace's built-in Chief of Staff. Server-owned: the
				// caller supplies only a runtime and a language, so a client
				// cannot mint an agent carrying `system_key` and thereby claim
				// the system instruction layer. Idempotent per workspace.
				// Set or remove env keys on many agents at once from the
				// agents list. Same access rule as /{id}/env below, applied
				// per agent; never returns values. See
				// internal/handler/agent_env_batch.go (GH #8765).
				r.Post("/env/batch", h.BatchUpdateAgentEnv)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetAgent)
					r.Put("/", h.UpdateAgent)
					r.Get("/apps", h.ListAgentApps)
					r.With(handler.RequireHumanActor).Put("/apps", h.UpdateAgentApps)
					r.Post("/archive", h.ArchiveAgent)
					r.Post("/restore", h.RestoreAgent)
					r.Post("/cancel-tasks", h.CancelAgentTasks)
					r.Get("/tasks", h.ListAgentTasks)
					r.Get("/skills", h.ListAgentSkills)
					r.Put("/skills", h.SetAgentSkills)
					r.Post("/skills/add", h.AddAgentSkills)
					r.Get("/labels", h.ListLabelsForAgent)
					r.Post("/labels", h.AttachLabelToAgent)
					r.Delete("/labels/{labelId}", h.DetachLabelFromAgent)
					r.Put("/skills/{skillId}/enabled", h.SetAgentSkillEnabled)
					r.Put("/runtime-skills/enabled", h.SetAgentRuntimeSkillEnabled)
					r.Delete("/skills/{skillId}", h.RemoveAgentSkill)
					// Workspace MCP servers assigned to this agent. Mirrors
					// the skills routes above: a library entry does nothing
					// until it is added here, and the binding carries its own
					// enabled toggle.
					r.Get("/mcp-servers", h.ListAgentMcpServers)
					r.Post("/mcp-servers", h.AddAgentMcpServer)
					r.Put("/mcp-servers/{serverId}/enabled", h.SetAgentMcpServerEnabled)
					r.Delete("/mcp-servers/{serverId}", h.RemoveAgentMcpServer)
					// Dedicated env-management endpoint. Admits the agent
					// owner or a workspace owner/admin; agent actors are
					// denied. Every reveal / write is audited to
					// activity_log. See MUL-2600, MUL-5438 and
					// internal/handler/agent_env.go.
					r.Get("/env", h.GetAgentEnv)
					r.Put("/env", h.UpdateAgentEnv)
				})
			})

			r.Route("/api/agent-builder/sessions", func(r chi.Router) {
				// The creation studio's unfinished drafts. Builder sessions are
				// invisible to every chat list (their carrier is kind='system'),
				// so this is the only route back to one.
				r.Get("/", h.ListAgentBuilderSessions)
				r.Post("/", h.CreateAgentBuilderSession)
				r.Patch("/{sessionId}/runtime", h.SwitchAgentBuilderRuntime)
				// Autosaved configuration, including edits the user has typed
				// but not sent. Read back through the list above.
				r.Put("/{sessionId}/draft", h.SaveAgentBuilderDraft)
			})

			// Skills
			r.Route("/api/skills", func(r chi.Router) {
				r.Get("/", h.ListSkills)
				r.Post("/", h.CreateSkill)
				r.Get("/search", h.SearchSkills)
				r.Post("/import", h.ImportSkill)
				r.Route("/{id}", func(r chi.Router) {
					r.Get("/", h.GetSkill)
					r.Put("/", h.UpdateSkill)
					r.Delete("/", h.DeleteSkill)
					r.Post("/refresh", h.RefreshSkill)
					r.Get("/labels", h.ListLabelsForSkill)
					r.Post("/labels", h.AttachLabelToSkill)
					r.Delete("/labels/{labelId}", h.DetachLabelFromSkill)
					r.Get("/files", h.ListSkillFiles)
					r.Put("/files", h.UpsertSkillFile)
					r.Delete("/files/{fileId}", h.DeleteSkillFile)
					r.Get("/versions", h.ListSkillVersions)
					r.Get("/versions/{version}", h.GetSkillVersion)
					r.Post("/versions/{version}/restore", h.RestoreSkillVersion)
				})
			})

			// Dashboard — workspace-wide token + run-time rollups for the
			// "/{slug}/dashboard" page. Optional ?project_id filter scopes
			// the rollup to a single project.
			r.Route("/api/dashboard", func(r chi.Router) {
				r.Get("/usage/daily", h.GetDashboardUsageDaily)
				r.Get("/usage/by-agent", h.GetDashboardUsageByAgent)
				r.Get("/usage/by-squad", h.GetDashboardUsageBySquad)
				r.Get("/agent-runtime", h.GetDashboardAgentRunTime)
				r.Get("/squad-runtime", h.GetDashboardSquadRunTime)
				r.Get("/runtime/daily", h.GetDashboardRunTimeDaily)
				r.Get("/failures/daily", h.GetDashboardFailuresDaily)
				r.Get("/failures/by-agent", h.GetDashboardFailuresByAgent)
				r.Get("/failures/by-squad", h.GetDashboardFailuresBySquad)
			})

			// Runtimes
			r.Route("/api/runtimes", func(r chi.Router) {
				r.Get("/", h.ListAgentRuntimes)
				r.Route("/{runtimeId}", func(r chi.Router) {
					r.Patch("/", h.UpdateAgentRuntime)
					r.Get("/usage", h.GetRuntimeUsage)
					r.Get("/usage/by-agent", h.GetRuntimeUsageByAgent)
					r.Get("/usage/by-hour", h.GetRuntimeUsageByHour)
					r.Get("/rate-limits", h.GetRuntimeRateLimits)
					r.Get("/activity", h.GetRuntimeTaskActivity)
					r.Post("/update", h.InitiateUpdate)
					r.Get("/update", h.GetActiveUpdate)
					r.Get("/update/{updateId}", h.GetUpdate)
					r.Post("/update/{updateId}/cancel", h.CancelUpdate)
					r.Post("/cli-tools/{tool}/ensure", h.EnsureRuntimeCLITool)
					r.Post("/models", h.InitiateListModels)
					r.Get("/models/{requestId}", h.GetModelListRequest)
					r.Post("/local-skills", h.InitiateListLocalSkills)
					r.Get("/local-skills/{requestId}", h.GetLocalSkillListRequest)
					r.Post("/local-skills/import", h.InitiateImportLocalSkill)
					r.Get("/local-skills/import/{requestId}", h.GetLocalSkillImportRequest)
					r.Delete("/", h.DeleteAgentRuntime)
					// Confirmed variant of DELETE: unbind every agent bound to
					// this runtime (they keep their configuration and chats and
					// need a new runtime to run again), cancel their tasks,
					// detach their task history, then delete the runtime — all
					// in one transaction. Used by the DeleteRuntimeDialog when
					// the strict DELETE refused with
					// `runtime_has_active_agents` and the user confirmed.
					r.Post("/unbind-agents-and-delete", h.UnbindAgentsAndDeleteRuntime)
					// Confirmed public-to-private transition. The normal PATCH
					// returns a structured plan when teammates still have agents
					// or active work on the runtime; this route applies that plan
					// atomically after the owner reviews it.
					// Legacy path for installed clients built against the
					// archive-and-delete contract (MUL-5559 renamed the
					// behaviour, not just the route). Same handler.
					r.Post("/archive-agents-and-delete", h.UnbindAgentsAndDeleteRuntime)
				})
			})

			// Tasks (user-facing, with ownership check)
			r.Post("/api/tasks/{taskId}/cancel", h.CancelTaskByUser)
			r.Post("/api/tasks/{taskId}/rerun", h.RerunTaskByUser)
			r.Post("/api/tasks/{taskId}/reassign", h.ReassignTaskByUser)

			// Workspace-wide agent task snapshot for presence derivation:
			// every active task + each agent's most recent terminal task.
			r.Get("/api/agent-task-snapshot", h.ListWorkspaceAgentTaskSnapshot)
			r.Get("/api/issue-wakeup-summaries", h.ListWorkspaceWakeupSummaries)
			r.Get("/api/issue-wakeups", h.ListWorkspaceWakeups)
			r.Get("/api/issue-wakeup-paused", h.ListPausedWakeups)
			r.Get("/api/system-wakeups", h.ListWorkspaceSystemWakeups)
			r.Put("/api/system-wakeups/{rule}", h.UpdateWorkspaceSystemWakeup)

			// Independent workspace-level list backing the issues-header
			// "agents working" chip and its assignee-id Table filter.
			r.Get("/api/working-agents", h.ListWorkspaceWorkingAgents)

			// Workspace-wide daily agent activity (last 30d, anchored on
			// completed_at). Backs the Agents-list sparkline (trailing 7d
			// slice) AND the agent detail "Last 30 days" panel.
			r.Get("/api/agent-activity-30d", h.GetWorkspaceAgentActivity30d)

			// Workspace-wide 30-day run counts per agent for the Agents-list RUNS column.
			r.Get("/api/agent-run-counts", h.GetWorkspaceAgentRunCounts)

			r.Route("/api/chat/sessions", func(r chi.Router) {
				r.Post("/", h.CreateChatSession)
				r.Get("/", h.ListChatSessions)
				r.Route("/{sessionId}", func(r chi.Router) {
					r.Get("/", h.GetChatSession)
					r.Patch("/", h.UpdateChatSession)
					r.Patch("/pin", h.SetChatSessionPinned)
					r.Patch("/archive", h.SetChatSessionArchived)
					r.Delete("/", h.DeleteChatSession)
					r.Post("/messages", h.SendChatMessage)
					// Explicit "refresh" of a turn's quick actions: re-runs the
					// daemon suggestion pass for the latest assistant reply (MUL-5149).
					r.Post("/quick-actions/regenerate", h.RegenerateChatQuickActions)
					r.Get("/messages", h.ListChatMessages)
					r.Get("/messages/page", h.ListChatMessagesPage)
					r.Get("/pending-task", h.GetPendingChatTask)
					r.Delete("/queued-tasks", h.ClearQueuedChatTasks)
					r.Post("/queued-tasks/{taskId}/prioritize", h.PrioritizeQueuedChatTask)
					r.Post("/read", h.MarkChatSessionRead)
					// Deferred-cancellation draft restores (#5219):
					// creator-only fetch + idempotent consume.
					r.Get("/draft-restores", h.ListChatDraftRestores)
					r.Delete("/draft-restores/{restoreId}", h.ConsumeChatDraftRestore)
					r.Get("/wakeups", h.ListChatSessionWakeups)
					r.Patch("/wakeups/{wakeupId}", h.RescheduleChatSessionWakeup)
					r.Post("/wakeups/{wakeupId}/cancel", h.CancelChatSessionWakeup)
					r.Post("/wakeups/{wakeupId}/retry", h.RetryChatSessionWakeup)
				})
			})
			r.Get("/api/chat/pending-tasks", h.ListPendingChatTasks)
			r.Get("/api/chat/pending-tasks/has-any", h.HasPendingChatTasks)
			r.Get("/api/chat/my-wakeups", h.ListMyChatWakeups)

			// Quick-agent bar: per-user pinned agents for one-tap new chats.
			r.With(h.RequireTrigger).Get("/api/chat/pinned-agents", h.ListChatPinnedAgents)
			r.With(h.RequireTrigger).Post("/api/chat/pinned-agents", h.PinChatAgent)
			r.With(h.RequireTrigger).Delete("/api/chat/pinned-agents/{agentId}", h.UnpinChatAgent)

			// Agent-facing channel reads (MUL-3871). The caller's task-scoped token
			// resolves to its own chat session; no session/channel id is passed, so
			// an agent can only read its own conversation. `history` is the channel
			// overview (top-level messages + thread metadata); `thread` reads one
			// thread (?id for a specific one, else the thread the session is in).
			r.Get("/api/chat/history", h.GetChatChannelHistory)
			r.Get("/api/chat/thread", h.GetChatThread)
			// Agent-facing chat wakeups: like history, scoped to the calling
			// turn's own conversation through its task token.
			r.Route("/api/chat/wakeups", func(r chi.Router) {
				r.Get("/", h.ListChatTurnWakeups)
				r.Post("/", h.CreateChatTurnWakeup)
				r.Put("/{wakeupId}", h.UpdateChatTurnWakeup)
				r.Post("/{wakeupId}/cancel", h.CancelChatTurnWakeup)
				r.Post("/{wakeupId}/finish", h.FinishChatTurnWakeup)
				r.Post("/{wakeupId}/checkin", h.CheckInChatTurnWakeup)
			})

			// Connected Apps (MUL-8516)
			// Connected Apps management and decisions are for people; runs
			// reach apps only through /api/apps/mcp.
			r.Route("/api/apps", func(r chi.Router) {
				r.Use(handler.RequireHumanActor)
				r.Get("/", h.GetAppsOverview)
				r.Get("/catalog", h.ListAppCatalog)
				r.Put("/settings", h.UpdateAppSettings)
				r.Post("/personal/connect", h.ConnectPersonalApp)
				r.Get("/personal/connections/{id}/impact", h.GetAppConnectionImpact)
				r.Delete("/personal/connections/{id}", h.DeleteAppConnection)
				r.Get("/rules", h.GetAppRules)
				r.Put("/rules", h.UpdateAppRules)
				r.Get("/activity", h.ListAppActivity)
				r.Get("/tools", h.ListAppTools)
				r.Put("/tools/class", h.UpdateAppToolClass)
				// Native Lark/Feishu CLI app connect flow (MUL-11014).
				r.Get("/lark/domains", h.ListLarkAppDomains)
				r.Post("/lark/register/begin", h.BeginLarkAppRegister)
				r.Post("/lark/register/poll", h.PollLarkAppRegister)
				r.Post("/lark/manual-app", h.SaveLarkManualApp)
				r.Post("/lark/auth/begin", h.BeginLarkAppAuth)
				r.Post("/lark/auth/poll", h.PollLarkAppAuth)
			})
			r.With(handler.RequireHumanActor).Get("/api/app-calls", h.ListIssueAppCalls)
			r.Route("/api/app-requests", func(r chi.Router) {
				r.Use(handler.RequireHumanActor)
				r.Get("/", h.ListAppRequests)
				r.Post("/{id}/approve", h.ApproveAppRequest)
				r.Post("/{id}/reject", h.RejectAppRequest)
			})

			// Inbox. Every handler here calls requireInboxOwnerAccess;
			// TestEveryInboxRouteDeniesMachineCredentialsWithoutOwnerTrigger
			// walks these routes and fails on one that skips it.
			r.Route("/api/inbox", func(r chi.Router) {
				r.Get("/", h.ListInbox)
				// Archived notifications, for the inbox's "Archived" sub-view.
				// Separate from "/" so the main list keeps its contract and
				// never carries the unbounded archive.
				r.Get("/archived", h.ListArchivedInbox)
				r.Get("/archived/page", h.ListArchivedInboxPage)
				r.Get("/archived/facets", h.GetArchivedInboxFacets)
				r.Get("/unread-count", h.CountUnreadInbox)
				// Cross-workspace unread summary: account-level, keyed on the
				// user. Backs the workspace-switcher dot for OTHER workspaces.
				r.Get("/unread-summary", h.UnreadInboxSummary)
				r.Post("/mark-all-read", h.MarkAllInboxRead)
				r.Post("/archive-all", h.ArchiveAllInbox)
				r.Post("/archive-all-read", h.ArchiveAllReadInbox)
				r.Post("/archive-completed", h.ArchiveCompletedInbox)
				// The caller's snoozed issues, for the Snoozed view (MUL-9333).
				r.Get("/snoozed", h.ListSnoozedInbox)
				// Every unread notification on one issue, for reading the issue
				// outside the inbox (MUL-8588).
				r.Post("/issues/{issueId}/read", h.MarkIssueInboxRead)
				// Issue-level snooze/unsnooze from outside the inbox (MUL-11141).
				r.Post("/issues/{issueId}/snooze", h.SnoozeInboxIssue)
				r.Post("/issues/{issueId}/unsnooze", h.UnsnoozeInboxIssue)
				r.Post("/{id}/read", h.MarkInboxRead)
				r.Post("/{id}/unread", h.MarkInboxUnread)
				r.Post("/{id}/archive", h.ArchiveInboxItem)
				r.Post("/{id}/unarchive", h.UnarchiveInboxItem)
				r.Post("/{id}/snooze", h.SnoozeInboxItem)
				r.Post("/{id}/unsnooze", h.UnsnoozeInboxItem)
				r.Delete("/{id}", h.DeleteInboxItem)
			})

			// Notification preferences
			r.Route("/api/notification-preferences", func(r chi.Router) {
				r.Use(h.RequireTrigger)
				r.Get("/", h.GetNotificationPreferences)
				r.Patch("/", h.PatchNotificationPreferences)
				r.Put("/", h.UpdateNotificationPreferences)
				r.Post("/auto-archive-prompt", h.ResolveAutoArchivePrompt)
			})
		})
	})

	return r, h
}

// buildLarkConnector wires the real WS long-conn connector that talks
// to /callback/ws/endpoint directly with app_id/app_secret. The
// connector wraps every read with a ctx-cancel watchdog so lease loss /
// shutdown breaks the blocking ReadMessage in bounded time — the
// invariant §4.4 leans on. A single connector instance serves every
// installation; its Run is parameterized by the installation, so the
// feishuChannel hands it the per-installation row.
//
// If the endpoint fetcher fails to initialize (typically a malformed
// MULTICA_LARK_CALLBACK_BASE_URL), we log and fall back to the
// NoopConnector so the lease / supervisor lifecycle still exercises
// against real DB rows. Inbound messages are silently dropped until
// the config is fixed; the boot log labels the mode "noop" so the
// degraded state is visible.
//
// Returns the connector plus a short label for the boot log:
// "ws-long-conn" in the healthy case, "noop" in the fallback case.
func buildLarkConnector(installSvc *lark.InstallationService, apiClient lark.APIClient) (lark.EventConnector, string) {
	endpointFetcher, err := lark.NewHTTPConnectionTokenFetcher(lark.HTTPConnectionTokenConfig{
		BaseURL: strings.TrimSpace(os.Getenv("MULTICA_LARK_CALLBACK_BASE_URL")),
		Logger:  slog.Default(),
	})
	if err != nil {
		slog.Error("lark ws: endpoint fetcher init failed; falling back to noop", "error", err)
		return lark.NewNoopConnector(slog.Default()), "noop"
	}
	decoder := lark.NewLarkJSONFrameDecoder()
	dialer := lark.NewGorillaDialer()
	if proxyURL := strings.TrimSpace(os.Getenv("MULTICA_LARK_WS_PROXY_URL")); proxyURL != "" {
		dialer.ProxyURL = proxyURL
	}
	credsProvider := lark.CredentialsProviderFunc(func(ctx context.Context, inst lark.Installation) (lark.InstallationCredentials, error) {
		secret, err := installSvc.DecryptAppSecret(inst)
		if err != nil {
			return lark.InstallationCredentials{}, err
		}
		creds := lark.InstallationCredentials{
			AppID:     inst.AppID,
			AppSecret: secret,
			Region:    lark.RegionOrDefault(inst.Region),
		}
		if inst.TenantKey.Valid {
			creds.TenantKey = inst.TenantKey.String
		}
		return creds, nil
	})
	// Inbound enricher: expands quoted replies / forwarded bundles AND
	// prefetches a window of surrounding group history (MUL-3084) into the
	// agent's body via the IM API before dispatch. It shares the
	// connector's resolved credentials and runs under the connector's
	// EnrichTimeout so it cannot overrun the Lark long-conn ACK budget.
	enricher := lark.NewInboundEnricher(apiClient, lark.InboundEnricherConfig{
		RecentContextSize: lark.DefaultRecentContextSize,
		Logger:            slog.Default(),
	})
	conn, err := lark.NewWSLongConnConnector(lark.WSConnectorConfig{
		Dialer:              dialer,
		EndpointFetcher:     endpointFetcher,
		FrameDecoder:        decoder,
		Enricher:            enricher,
		CredentialsProvider: credsProvider,
		InboundVerifier:     installSvc,
		Logger:              slog.Default(),
	})
	if err != nil {
		slog.Error("lark ws: connector init failed; falling back to noop", "error", err)
		return lark.NewNoopConnector(slog.Default()), "noop"
	}
	return conn, "ws-long-conn"
}

// membershipChecker implements realtime.MembershipChecker using database queries.
type membershipChecker struct {
	handler *handler.Handler
	queries *db.Queries
}

// IsMember answers for realtime, which guests (MUL-9420) do not get: see
// GetRealtimeMemberships.
func (mc *membershipChecker) IsMember(ctx context.Context, userID, workspaceID string) (bool, error) {
	if mc.handler != nil && mc.handler.Personal != nil {
		p := mc.handler.Personal
		if userID != p.UserID || workspaceID != p.WorkspaceID {
			return false, nil
		}
	}
	member, err := mc.queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{
		UserID:      parseUUID(userID),
		WorkspaceID: parseUUID(workspaceID),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return !projectaccess.IsGuestRole(member.Role), nil
}

func (mc *membershipChecker) Members(ctx context.Context, identities []realtime.MembershipIdentity) (map[realtime.MembershipIdentity]bool, error) {
	params := db.GetRealtimeMembershipsParams{}
	for _, identity := range identities {
		userID, err := util.ParseUUID(identity.UserID)
		if err != nil {
			return nil, err
		}
		workspaceID, err := util.ParseUUID(identity.WorkspaceID)
		if err != nil {
			return nil, err
		}
		params.UserIds = append(params.UserIds, userID)
		params.WorkspaceIds = append(params.WorkspaceIds, workspaceID)
	}
	rows, err := mc.queries.GetRealtimeMemberships(ctx, params)
	if err != nil {
		return nil, err
	}
	type pair struct{ workspaceID, userID pgtype.UUID }
	current := make(map[pair]bool, len(rows))
	for _, row := range rows {
		current[pair{row.WorkspaceID, row.UserID}] = true
	}
	// Return the exact request keys, including valid UUID spellings that are
	// different from the database's canonical lowercase rendering.
	members := make(map[realtime.MembershipIdentity]bool, len(rows))
	for i, identity := range identities {
		if mc.handler != nil && mc.handler.Personal != nil {
			p := mc.handler.Personal
			if identity.UserID != p.UserID || identity.WorkspaceID != p.WorkspaceID {
				continue
			}
		}
		if current[pair{params.WorkspaceIds[i], params.UserIds[i]}] {
			members[identity] = true
		}
	}
	return members, nil
}

// patResolver implements realtime.PATResolver using database queries.
// newPublicMCPBackendRouter builds the strictly allowlisted in-process router
// invoked by the public MCP gateway. Sensitive routes (PAT minting,
// agent secrets, member admin, destructive deletes) are intentionally absent.
func newPublicMCPBackendRouter(h *handler.Handler, queries *db.Queries) http.Handler {
	r := chi.NewRouter()
	r.Use(h.PersonalScope)
	r.Get("/api/workspaces", h.ListWorkspaces)
	r.With(middleware.RequireWorkspaceMemberFromURL(queries, "id")).Get("/api/workspaces/{id}/members", h.ListMembersWithUser)

	r.Group(func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMember(queries))

		r.Route("/api/issues", func(r chi.Router) {
			r.Get("/search", h.SearchIssues)
			r.Get("/", h.ListIssues)
			r.Post("/", h.CreateIssue)
			r.Route("/{id}", func(r chi.Router) {
				r.Get("/", h.GetIssue)
				r.Put("/", h.UpdateIssue)
				r.Post("/description/edits", h.EditIssueDescription)
				r.Get("/comments", h.ListComments)
				r.Get("/comments/{commentId}", h.GetIssueComment)
				r.Get("/pinned-comments", h.ListPinnedComments)
				r.Post("/comments", h.CreateComment)
			})
		})

		r.Route("/api/docs", func(r chi.Router) {
			r.Use(h.PreferTrigger)
			r.Get("/", h.ListDocTree)
			r.Get("/search", h.SearchDocs)
			r.Post("/", h.CreateDoc)
			r.Route("/{id}", func(r chi.Router) {
				r.Get("/", h.GetDoc)
				r.Patch("/", h.UpdateDoc)
				r.Post("/edits", h.EditDoc)
			})
		})

		r.Route("/api/projects", func(r chi.Router) {
			r.Get("/search", h.SearchProjects)
			r.Get("/", h.ListProjects)
			r.Route("/{id}", func(r chi.Router) {
				r.Get("/", h.GetProject)
				r.Get("/resources", h.ListProjectResources)
			})
		})

		r.Get("/api/agents", h.ListAgents)
		r.Get("/api/squads", h.ListSquads)
	})
	return r
}

// patCache is shared with the Auth and DaemonAuth middlewares so a token
// revoke through any path invalidates the cache for all of them. Nil
// cache is supported and degrades to direct DB lookups.
type patResolver struct {
	queries *db.Queries
	cache   *auth.PATCache
}

func (pr *patResolver) ResolveToken(ctx context.Context, token string) (string, bool) {
	return pr.ResolveTokenForWorkspace(ctx, token, "")
}

func (pr *patResolver) ResolveTokenForWorkspace(ctx context.Context, token, workspaceID string) (string, bool) {
	hash := auth.HashToken(token)

	if entry, ok := pr.cache.GetEntry(ctx, hash); ok {
		if !auth.PATAllowsREST(entry.Scopes) {
			return "", false
		}
		if entry.WorkspaceID != "" && (workspaceID == "" || entry.WorkspaceID != workspaceID) {
			return "", false
		}
		return entry.UserID, true
	}

	pat, err := pr.queries.GetPersonalAccessTokenByHash(ctx, hash)
	if err != nil {
		return "", false
	}

	userID := util.UUIDToString(pat.UserID)
	wsID := ""
	if pat.WorkspaceID.Valid {
		wsID = util.UUIDToString(pat.WorkspaceID)
	}
	entry := auth.CachedPAT{
		UserID:      userID,
		TokenPrefix: pat.TokenPrefix,
		Scopes:      pat.Scopes,
		WorkspaceID: wsID,
	}

	var expiresAt time.Time
	if pat.ExpiresAt.Valid {
		expiresAt = pat.ExpiresAt.Time
	}
	pr.cache.SetEntry(ctx, hash, entry, auth.TTLForExpiry(time.Now(), expiresAt))

	if !auth.PATAllowsREST(pat.Scopes) {
		return "", false
	}
	if wsID != "" && (workspaceID == "" || wsID != workspaceID) {
		return "", false
	}

	// Cache miss = first WS auth in this TTL window. Refresh last_used_at;
	// subsequent connects within the window skip the write.
	go pr.queries.UpdatePersonalAccessTokenLastUsed(context.Background(), pat.ID)

	return userID, true
}

// parseUUID is a thin alias for util.MustParseUUID. Call sites here are all
// internal round-trips of DB-sourced UUIDs (e.g. issue.ID, e.ActorID), so an
// invalid value indicates a programming error and should panic loudly.
func parseUUID(s string) pgtype.UUID {
	return util.MustParseUUID(s)
}

// optionalUUID returns a NULL pgtype.UUID for an empty string and otherwise
// behaves like parseUUID. Use this for actor IDs on events where the producer
// may legitimately be a "system" actor with no member/agent attribution
// (e.g. GitHub webhook auto-status sync) — the activity_log and inbox_item
// tables both allow actor_id to be NULL.
func optionalUUID(s string) pgtype.UUID {
	if s == "" {
		return pgtype.UUID{}
	}
	return util.MustParseUUID(s)
}

func splitAndTrim(s string) []string {
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	res := make([]string, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed != "" {
			res = append(res, trimmed)
		}
	}
	return res
}
