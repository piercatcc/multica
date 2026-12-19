package middleware

import (
	"math"
	"net/http"
	"strconv"
	"time"

	publicapiv1 "github.com/multica-ai/multica/server/pkg/publicapi/v1"
)

// PluginRateLimit enforces a separate fixed window per credential.
func PluginRateLimit(limit int, window time.Duration) func(http.Handler) http.Handler {
	return fixedWindow(limit, window, credentialKey, func(w http.ResponseWriter, r *http.Request, retry time.Duration) {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(retry.Seconds()))))
		publicapiv1.WriteProblem(w, r, http.StatusTooManyRequests, "rate_limited", "Plugin API rate limit exceeded")
	})
}
