package auth

import (
	"testing"
)

func TestIsDevEnv(t *testing.T) {
	tests := []struct {
		appEnv string
		want   bool
	}{
		{"development", true},
		{"dev", true},
		{"local", true},
		{"test", true},
		{"DEVELOPMENT", true},
		{"  Local \t", true},
		{"", false},
		{"   ", false},
		{"production", false},
		{"PRODUCTION", false},
		{"prod", false},
		{"prd", false},
		{"staging", false},
		{"develop", false},
		{"testing", false},
	}

	for _, tt := range tests {
		if got := IsDevEnv(tt.appEnv); got != tt.want {
			t.Errorf("IsDevEnv(%q) = %v, want %v", tt.appEnv, got, tt.want)
		}
	}
}

func TestValidateJWTSecretForEnv(t *testing.T) {
	strong := "a1b2c3d4e5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f70819"
	tests := []struct {
		name    string
		secret  string
		appEnv  string
		wantErr bool
	}{
		{"empty_env_rejects_empty_secret", "", "", true},
		{"empty_env_rejects_default_secret", defaultJWTSecret, "", true},
		{"prod_rejects_empty_secret", "", "prod", true},
		{"prod_rejects_default_secret", defaultJWTSecret, "prod", true},
		{"prod_rejects_compose_default", "change-me-in-production", "prod", true},
		{"production_rejects_empty_secret", "", "production", true},
		{"staging_rejects_empty_secret", "", "staging", true},
		{"empty_env_accepts_strong_secret", strong, "", false},
		{"prod_accepts_strong_secret", strong, "prod", false},
		{"development_allows_empty_secret", "", "development", false},
		{"dev_allows_default_secret", defaultJWTSecret, "dev", false},
		{"local_allows_compose_default", "change-me-in-production", "local", false},
		{"test_allows_empty_secret", "", "test", false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := ValidateJWTSecretForEnv(tt.secret, tt.appEnv)
			if tt.wantErr && err == nil {
				t.Fatalf("ValidateJWTSecretForEnv(%q, %q) = nil, want error", tt.secret, tt.appEnv)
			}
			if !tt.wantErr && err != nil {
				t.Fatalf("ValidateJWTSecretForEnv(%q, %q) = %v, want nil", tt.secret, tt.appEnv, err)
			}
		})
	}
}
