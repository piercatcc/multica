package service

import (
	"context"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type queryCountingPool struct {
	*pgxpool.Pool
	queries atomic.Int32
}

func (p *queryCountingPool) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	if strings.Contains(sql, "-- name: ListDueWakeups ") {
		p.queries.Add(1)
	}
	return p.Pool.Query(ctx, sql, args...)
}
