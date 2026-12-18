package service

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// NewRequestIdempotencyKey is used only when an HTTP caller omitted its key;
// the generated value scopes idempotency to that single request.
func NewRequestIdempotencyKey() string { return uuid.NewString() }

func validAutopilotExecutionSource(source string) bool {
	switch source {
	case "schedule", "manual", "webhook", "api":
		return true
	default:
		return false
	}
}

// A retried request reuses the same run. The unique index also protects
// concurrent callers that both miss the initial lookup.
func (s *AutopilotService) createAutopilotRun(
	ctx context.Context, idempotencyKey string, params db.CreateAutopilotRunParams,
) (db.AutopilotRun, bool, error) {
	source := params.Source
	if !validAutopilotExecutionSource(source) {
		return db.AutopilotRun{}, false, fmt.Errorf("invalid autopilot execution source %q", source)
	}
	key := db.GetAutopilotRunByIdempotencyKeyParams{
		AutopilotID:    params.AutopilotID,
		IdempotencyKey: pgtype.Text{String: idempotencyKey, Valid: idempotencyKey != ""},
	}
	if key.IdempotencyKey.Valid {
		existing, err := s.Queries.GetAutopilotRunByIdempotencyKey(ctx, key)
		if err == nil {
			return existing, true, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return db.AutopilotRun{}, false, fmt.Errorf("lookup idempotent run: %w", err)
		}
	}
	params.IdempotencyKey = key.IdempotencyKey
	run, err := s.Queries.CreateAutopilotRun(ctx, params)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "uq_autopilot_run_idempotency_key" {
		// A concurrent request with the same key inserted first.
		existing, lookupErr := s.Queries.GetAutopilotRunByIdempotencyKey(ctx, key)
		if lookupErr != nil {
			return db.AutopilotRun{}, false, fmt.Errorf("load concurrent idempotent run: %w", lookupErr)
		}
		return existing, true, nil
	}
	if err != nil {
		return db.AutopilotRun{}, false, err
	}
	return run, false, nil
}

type autopilotRunCompletion struct {
	ID     pgtype.UUID
	Result []byte
}

type autopilotRunFailure struct {
	ID            pgtype.UUID
	FailureReason pgtype.Text
	ReasonCode    pgtype.Text
}

func (s *AutopilotService) completeAutopilotRun(ctx context.Context, params autopilotRunCompletion) (db.AutopilotRun, error) {
	return s.Queries.UpdateAutopilotRunTerminal(ctx, db.UpdateAutopilotRunTerminalParams{
		TerminalStatus: "completed",
		Result:         params.Result,
		RunID:          params.ID,
	})
}

func (s *AutopilotService) failAutopilotRun(ctx context.Context, params autopilotRunFailure) (db.AutopilotRun, error) {
	return s.Queries.UpdateAutopilotRunTerminal(ctx, db.UpdateAutopilotRunTerminalParams{
		TerminalStatus: "failed",
		FailureReason:  params.FailureReason,
		ReasonCode:     params.ReasonCode,
		RunID:          params.ID,
	})
}

func (s *AutopilotService) skipAutopilotRun(ctx context.Context, params db.UpdateAutopilotRunSkippedParams) (db.AutopilotRun, error) {
	return s.Queries.UpdateAutopilotRunTerminal(ctx, db.UpdateAutopilotRunTerminalParams{
		TerminalStatus: "skipped",
		FailureReason:  params.FailureReason,
		ReasonCode:     params.ReasonCode,
		RunID:          params.ID,
	})
}

func (s *AutopilotService) recoverPartialAutopilotRun(ctx context.Context, run db.AutopilotRun) (bool, error) {
	rows, err := s.Queries.RecoverPartialAutopilotRun(ctx, run.ID)
	return rows > 0, err
}

func (s *AutopilotService) FailAutopilotRunsByIssue(ctx context.Context, issueID pgtype.UUID) error {
	_, err := s.Queries.FailAutopilotRunsByIssue(ctx, issueID)
	return err
}
