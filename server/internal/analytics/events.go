package analytics

const (
	SourceManual    = "manual"
	SourceChat      = "chat"
	SourceAutopilot = "autopilot"
)

type TaskContext struct {
	UserID         string
	WorkspaceID    string
	AgentID        string
	TaskID         string
	IssueID        string
	ChatSessionID  string
	AutopilotRunID string
	Source         string
	RuntimeMode    string
	Provider       string
	IsDemo         bool
}
