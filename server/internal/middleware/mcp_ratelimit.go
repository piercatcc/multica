package middleware

import (
	"math"
	"net/http"
	"strconv"
	"time"
)

// MCPRateLimit enforces a separate fixed window per credential.
func MCPRateLimit(limit int, window time.Duration) func(http.Handler) http.Handler {
	return fixedWindow(limit, window, credentialKey, func(w http.ResponseWriter, r *http.Request, retry time.Duration) {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(retry.Seconds()))))
		writeError(w, http.StatusTooManyRequests, "MCP rate limit exceeded")
	})
}
