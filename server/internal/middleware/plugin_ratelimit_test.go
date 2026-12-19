package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	publicapiv1 "github.com/multica-ai/multica/server/pkg/publicapi/v1"
)

func TestPluginRateLimitIsPerCredentialAndUsesStableProblem(t *testing.T) {
	handler := PluginRateLimit(1, time.Minute)(okHandler)

	call := func(token string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodGet, "/v1/issues/MUL-1", nil)
		request.Header.Set("Authorization", "Bearer "+token)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}

	if response := call("mpi_first-secret"); response.Code != http.StatusOK {
		t.Fatalf("first credential call status = %d", response.Code)
	}
	limited := call("mpi_first-secret")
	if limited.Code != http.StatusTooManyRequests || limited.Header().Get("Retry-After") != "60" {
		t.Fatalf("limited response status=%d retry-after=%q body=%s", limited.Code, limited.Header().Get("Retry-After"), limited.Body.String())
	}
	var problem publicapiv1.Problem
	if err := json.Unmarshal(limited.Body.Bytes(), &problem); err != nil {
		t.Fatalf("decode problem: %v", err)
	}
	if problem.Code != "rate_limited" || problem.RequestID == "" || problem.Error == "" {
		t.Fatalf("unexpected problem: %+v", problem)
	}
	if response := call("mpi_second-secret"); response.Code != http.StatusOK {
		t.Fatalf("different credential shared budget: status=%d", response.Code)
	}

}
