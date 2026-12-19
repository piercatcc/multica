package handler

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Use the server clock. A silent tool may still be working, so this is
// display metadata only and never changes task state or watchdog deadlines.
type runProgress struct {
	At           time.Time `json:"at"`
	Event        string    `json:"event"`
	Seq          int32     `json:"seq"`
	QuietMinutes int       `json:"quiet_minutes"`
}

func (h *Handler) hydrateRunProgress(ctx context.Context, workspaceID, viewerID string, tasks []AgentTaskResponse) {
	var ids []pgtype.UUID
	for i := range tasks {
		task := &tasks[i]
		if task.Status == "running" && !task.Restricted && task.StartedAt != nil {
			ids = append(ids, parseUUID(task.ID))
		}
	}
	if len(ids) == 0 {
		return
	}
	rows, err := h.Queries.ListRunningTaskProgress(ctx, db.ListRunningTaskProgressParams{
		WorkspaceID: parseUUID(workspaceID), ViewerID: parseUUIDOrInvalid(viewerID), TaskIds: ids,
	})
	if err != nil {
		slog.WarnContext(ctx, "snapshot progress unavailable", "error", err)
		return
	}
	now := time.Now()
	byID := make(map[string]*runProgress, len(rows))
	for _, row := range rows {
		if !row.ProgressAt.Valid {
			continue
		}
		at := row.ProgressAt.Time.UTC()
		byID[uuidToString(row.ID)] = &runProgress{At: at, Event: row.EventType, Seq: row.ProgressSeq, QuietMinutes: max(0, int(now.Sub(at)/time.Minute))}
	}
	for i := range tasks {
		tasks[i].Progress = byID[tasks[i].ID]
	}
}
