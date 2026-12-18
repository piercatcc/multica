package main

import (
	"log/slog"
	"net"
	"os"
	"strings"

	"github.com/redis/go-redis/v9"

	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// apiRateLimitConfigFromEnv reads the deployment's API rate limits
// (MUL-11336). Every limit defaults to 0, unlimited, so a deployment limits
// nothing until it sets one.
func apiRateLimitConfigFromEnv(trustedProxies []*net.IPNet) middleware.APIRateLimitConfig {
	action := middleware.APIRateLimitEnforce
	if raw := strings.ToLower(strings.TrimSpace(os.Getenv("RATE_LIMIT_API_ACTION"))); raw != "" {
		switch middleware.APIRateLimitAction(raw) {
		case middleware.APIRateLimitOff, middleware.APIRateLimitObserve, middleware.APIRateLimitEnforce:
			action = middleware.APIRateLimitAction(raw)
		default:
			slog.Warn("invalid env var, using default", "name", "RATE_LIMIT_API_ACTION", "value", raw, "default", action)
		}
	}
	return middleware.APIRateLimitConfig{
		Action:                 action,
		PATPerHour:             envNonNegativeInt("RATE_LIMIT_API_PAT_PER_HOUR", 0),
		SessionPerHour:         envNonNegativeInt("RATE_LIMIT_API_SESSION_PER_HOUR", 0),
		TaskPerHour:            envNonNegativeInt("RATE_LIMIT_API_TASK_PER_HOUR", 0),
		UnauthenticatedPerHour: envNonNegativeInt("RATE_LIMIT_API_UNAUTHENTICATED_PER_HOUR", 0),
		TrustedProxies:         trustedProxies,
	}
}

func newAPIRateLimiter(
	cfg middleware.APIRateLimitConfig,
	rdb redis.UniversalClient,
	queries *db.Queries,
	metrics *obsmetrics.BusinessMetrics,
) *middleware.APIRateLimiter {
	deps := middleware.APIRateLimitDeps{Redis: rdb, Queries: queries}
	if metrics != nil {
		deps.Metrics = metrics
	}
	return middleware.NewAPIRateLimiter(cfg, deps)
}
