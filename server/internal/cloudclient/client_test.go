package cloudclient

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClientDoNotifiesAccountDeletion(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Fatalf("method = %s, want POST", r.Method)
		}
		if r.URL.Path != "/base/api/v1/users/01972f7e-7e8d-77ef-a13d-1b0ce3e9c001/deleted" {
			t.Fatalf("path = %s, want /base/api/v1/users/01972f7e-7e8d-77ef-a13d-1b0ce3e9c001/deleted", r.URL.Path)
		}
		if got := r.Header.Get("Accept"); got != "application/json" {
			t.Fatalf("Accept = %q", got)
		}
		if got := r.Header.Get("Content-Type"); got != "application/json" {
			t.Fatalf("Content-Type = %q", got)
		}
		if got := r.Header.Get("X-User-ID"); got != "01972f7e-7e8d-77ef-a13d-1b0ce3e9c001" {
			t.Fatalf("X-User-ID = %q", got)
		}
		if got := r.Header.Get("X-Request-ID"); got != "request-123" {
			t.Fatalf("X-Request-ID = %q", got)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatalf("read body: %v", err)
		}
		if got := string(body); got != `{}` {
			t.Fatalf("body = %s", got)
		}
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{}`))
	}))
	defer srv.Close()

	client := NewClient(Config{BaseURL: srv.URL + "/base/"})
	resp, err := client.Do(context.Background(), Request{
		Method:    http.MethodPost,
		Path:      "/api/v1/users/01972f7e-7e8d-77ef-a13d-1b0ce3e9c001/deleted",
		Body:      []byte(`{}`),
		UserID:    "01972f7e-7e8d-77ef-a13d-1b0ce3e9c001",
		RequestID: "request-123",
	})
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	if got := string(resp.Body); got != `{}` {
		t.Fatalf("response body = %s", got)
	}
}

func TestClientDoDisabled(t *testing.T) {
	client := NewClient(Config{})
	_, err := client.Do(context.Background(), Request{Method: http.MethodGet, Path: "/healthz"})
	if !errors.Is(err, ErrDisabled) {
		t.Fatalf("err = %v, want ErrDisabled", err)
	}
}

func TestClientDoInvalidBaseURL(t *testing.T) {
	client := NewClient(Config{BaseURL: "http://%"})
	_, err := client.Do(context.Background(), Request{Method: http.MethodGet, Path: "/healthz"})
	if !errors.Is(err, ErrInvalidBaseURL) {
		t.Fatalf("err = %v, want ErrInvalidBaseURL", err)
	}
}

func TestClientDoSendsServiceToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Values("Authorization"); len(got) != 1 || got[0] != "Bearer cloud-secret" {
			t.Fatalf("Authorization = %q, want the configured service token", got)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	client := NewClient(Config{BaseURL: srv.URL, ServiceToken: " cloud-secret "})
	_, err := client.Do(context.Background(), Request{
		Method: http.MethodGet,
		Path:   "/api/v1/users/01972f7e-7e8d-77ef-a13d-1b0ce3e9c001/deletion-blockers",
	})
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
}

func TestClientDoOmitsAuthorizationWithoutServiceToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "" {
			t.Fatalf("Authorization = %q, want absent", got)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	client := NewClient(Config{BaseURL: srv.URL})
	if _, err := client.Do(context.Background(), Request{Method: http.MethodGet, Path: "/api/v1/users/01972f7e-7e8d-77ef-a13d-1b0ce3e9c001/deletion-blockers"}); err != nil {
		t.Fatalf("Do: %v", err)
	}
}

func TestClientDoDoesNotFollowRedirects(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, _ *http.Request) {
		t.Fatal("redirect target must not be called")
	}))
	defer target.Close()
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer source.Close()

	client := NewClient(Config{BaseURL: source.URL, ServiceToken: "cloud-secret"})
	resp, err := client.Do(context.Background(), Request{Method: http.MethodGet, Path: "/api/v1/users/01972f7e-7e8d-77ef-a13d-1b0ce3e9c001/deletion-blockers"})
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("status = %d, want the redirect response itself", resp.StatusCode)
	}
}

func TestClientDoSubscriptionSummary(t *testing.T) {
	const id = "01972f7e-7e8d-77ef-a13d-1b0ce3e9c001"
	const path = "/api/v1/subscriptions/" + id + "/summary"
	const body = `{"cancel_at_period_end":false,"available_actions":{"checkout":false}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != path || r.URL.RawQuery != "" {
			t.Errorf("unexpected summary request: %s %s", r.Method, r.URL)
		}
		if r.Header.Get("Authorization") != "Bearer test-token" || r.Header.Get("X-User-ID") != id {
			t.Error("subscription check lost its service or user identity")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	defer srv.Close()
	client := NewClient(Config{BaseURL: srv.URL, ServiceToken: "test-token"})
	res, err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: path, UserID: id, Op: "billing"})
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK || string(res.Body) != body {
		t.Fatalf("unexpected summary response: %d %q", res.StatusCode, res.Body)
	}
}
