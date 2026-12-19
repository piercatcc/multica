package middleware

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ipv6RateLimitMask aggregates IPv6 clients to their /64 prefix so an attacker
// rotating interface identifiers within a standard /64 allocation shares one
// rate-limit bucket.
var ipv6RateLimitMask = net.CIDRMask(64, 128)

// memoryRateLimitMaxBuckets caps the number of distinct IP keys held in an
// in-memory limiter so an IP-spray cannot grow process memory unboundedly.
const memoryRateLimitMaxBuckets = 100_000

// ParseTrustedProxies parses a comma-separated list of CIDRs into a
// slice of *net.IPNet. Invalid entries are warned and skipped.
// Returns nil if raw is empty (default: never trust X-Forwarded-For).
func ParseTrustedProxies(raw string) []*net.IPNet {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	var nets []*net.IPNet
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		_, cidr, err := net.ParseCIDR(p)
		if err != nil {
			slog.Warn("ratelimit: invalid trusted proxy CIDR, skipping", "cidr", p, "error", err)
			continue
		}
		nets = append(nets, cidr)
	}
	return nets
}

type memoryRateBucket struct {
	count     int
	expiresAt time.Time
}

func MemoryRateLimit(limit int, window time.Duration, trustedProxies []*net.IPNet) func(http.Handler) http.Handler {
	return fixedWindow(limit, window, func(r *http.Request) string {
		return rateLimitKey(r.URL.Path, extractIP(r, trustedProxies))
	}, func(w http.ResponseWriter, _ *http.Request, d time.Duration) { writeRateLimited(w, d) })
}

func credentialKey(r *http.Request) string {
	digest := sha256.Sum256([]byte(BearerToken(r)))
	return string(digest[:])
}

func fixedWindow(limit int, window time.Duration, keyFor func(*http.Request) string, reject func(http.ResponseWriter, *http.Request, time.Duration)) func(http.Handler) http.Handler {
	var mu sync.Mutex
	var sweep time.Time
	buckets := make(map[string]memoryRateBucket)
	return func(next http.Handler) http.Handler {
		if limit <= 0 || window <= 0 {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := keyFor(r)
			mu.Lock()
			now := time.Now()
			if !now.Before(sweep) {
				for k, b := range buckets {
					if !now.Before(b.expiresAt) {
						delete(buckets, k)
					}
				}
				sweep = now.Add(min(window, time.Minute))
			}
			b, ok := buckets[key]
			if !ok && len(buckets) >= memoryRateLimitMaxBuckets {
				retry := sweep.Sub(now)
				mu.Unlock()
				reject(w, r, retry)
				return
			}
			if !now.Before(b.expiresAt) {
				b = memoryRateBucket{expiresAt: now.Add(window)}
			}
			if b.count >= limit {
				mu.Unlock()
				reject(w, r, b.expiresAt.Sub(now))
				return
			}
			b.count++
			buckets[key] = b
			mu.Unlock()
			next.ServeHTTP(w, r)
		})
	}
}

func writeRateLimited(w http.ResponseWriter, retryAfter time.Duration) {
	secs := int(math.Ceil(retryAfter.Seconds()))
	if secs < 1 {
		secs = 1
	}
	w.Header().Set("Retry-After", fmt.Sprintf("%d", secs))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusTooManyRequests)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": "too many requests"})
}

// ClientIP is the client key the rate limiters use: the caller's IP, from
// X-Forwarded-For only behind a trusted proxy, with IPv6 aggregated to /64.
func ClientIP(r *http.Request, trustedProxies []*net.IPNet) string {
	return extractIP(r, trustedProxies)
}

// extractIP determines the client IP key for rate limiting purposes.
// It only honors X-Forwarded-For when RemoteAddr is from a trusted proxy,
// and aggregates IPv6 addresses to their /64 prefix.
func extractIP(r *http.Request, trustedProxies []*net.IPNet) string {
	remoteHost, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		remoteHost = r.RemoteAddr
	}

	if len(trustedProxies) > 0 {
		remoteIP := net.ParseIP(remoteHost)
		if remoteIP != nil && isTrustedProxy(remoteIP, trustedProxies) {
			if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
				// Walk right-to-left: the rightmost non-trusted entry is
				// the last hop before the trusted proxy chain.
				parts := strings.Split(xff, ",")
				for i := len(parts) - 1; i >= 0; i-- {
					candidate := net.ParseIP(strings.TrimSpace(parts[i]))
					if candidate != nil && !isTrustedProxy(candidate, trustedProxies) {
						return normalizeRateLimitIP(candidate)
					}
				}
			}
		}
	}

	// Default: use RemoteAddr in canonical rate-limit form.
	if ip := net.ParseIP(remoteHost); ip != nil {
		return normalizeRateLimitIP(ip)
	}
	return remoteHost
}

func normalizeRateLimitIP(ip net.IP) string {
	if v4 := ip.To4(); v4 != nil {
		return v4.String()
	}
	return ip.Mask(ipv6RateLimitMask).String() + "/64"
}

func isTrustedProxy(ip net.IP, cidrs []*net.IPNet) bool {
	for _, cidr := range cidrs {
		if cidr.Contains(ip) {
			return true
		}
	}
	return false
}

func rateLimitKey(path, ip string) string {
	sanitized := strings.TrimPrefix(path, "/")
	sanitized = strings.ReplaceAll(sanitized, "/", ":")
	return fmt.Sprintf("mul:ratelimit:%s:%s", sanitized, ip)
}

// localBuckets uses the theoretical arrival time of the next request to
// enforce a burst of limit requests and a steady rate of limit per period.
type localBuckets struct {
	mu    sync.Mutex
	next  map[string]time.Time
	sweep time.Time
}
type quota struct {
	allowed                bool
	remaining              int
	resetAfter, retryAfter time.Duration
}

func (l *localBuckets) take(key string, limit int, period time.Duration) quota {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if l.next == nil {
		l.next = make(map[string]time.Time)
	}
	if !now.Before(l.sweep) {
		for k, end := range l.next {
			if !end.After(now) {
				delete(l.next, k)
			}
		}
		l.sweep = now.Add(time.Minute)
	}
	next, ok := l.next[key]
	if !ok && len(l.next) >= memoryRateLimitMaxBuckets {
		return quota{retryAfter: l.sweep.Sub(now), resetAfter: l.sweep.Sub(now)}
	}
	if next.Before(now) {
		next = now
	}
	interval := max(time.Nanosecond, period/time.Duration(limit))
	debt := next.Sub(now)
	if debt+interval > period {
		return quota{resetAfter: debt, retryAfter: debt + interval - period}
	}
	l.next[key] = next.Add(interval)
	return quota{allowed: true, remaining: int((period - debt - interval) / interval), resetAfter: debt + interval}
}
