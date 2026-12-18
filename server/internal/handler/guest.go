package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const WorkspaceGuestsConfigKey = "workspace_guests"

func (h *Handler) isGuest(r *http.Request, workspaceID, userID string) bool {
	if m, ok := ctxMember(r.Context()); ok && uuidToString(m.WorkspaceID) == workspaceID && uuidToString(m.UserID) == userID {
		return projectaccess.IsGuestRole(m.Role)
	}
	m, err := h.getWorkspaceMember(r.Context(), userID, workspaceID)
	return err == nil && projectaccess.IsGuestRole(m.Role)
}

// guestMentionForbidden reports whether content carries a mention a guest may
// not write: an agent or a squad, which would ask an agent to run, or @all,
// which would notify the whole workspace. Creating and editing a comment
// apply the same rule.
func guestMentionForbidden(content string) bool {
	for _, m := range util.ParseMentions(content) {
		if m.Type == "agent" || m.Type == "squad" || m.IsMentionAll() {
			return true
		}
	}
	return false
}

const guestMentionForbiddenMessage = "guests cannot mention agents, squads or everyone"

// refuseGuestMention writes a 403 when a guest member writes a comment with a
// mention guestMentionForbidden rejects.
func (h *Handler) refuseGuestMention(w http.ResponseWriter, r *http.Request, workspaceID, userID, actorType, content string) bool {
	if actorType != "member" || !h.isGuest(r, workspaceID, userID) || !guestMentionForbidden(content) {
		return false
	}
	writeError(w, http.StatusForbidden, guestMentionForbiddenMessage)
	return true
}

// guestTaskView is all of a run a guest is shown: that an agent is working on
// the issue and since when, without its working directory, handoff, trigger
// or result.
func guestTaskView(full AgentTaskResponse) AgentTaskResponse {
	view := restrictedTaskResponse(full)
	view.IssueID = full.IssueID
	return view
}

// guestAgentIDs is the set of agents a guest meets in its projects.
func (h *Handler) guestAgentIDs(ctx context.Context, member db.Member) (map[[16]byte]bool, error) {
	ids, err := h.Queries.ListAgentIDsSeenByGuest(ctx, db.ListAgentIDsSeenByGuestParams{
		WorkspaceID: member.WorkspaceID, UserID: member.UserID,
	})
	if err != nil {
		return nil, err
	}
	seen := make(map[[16]byte]bool, len(ids))
	for _, id := range ids {
		if id.Valid {
			seen[id.Bytes] = true
		}
	}
	return seen, nil
}

// errLastOwner reports that a change would leave the workspace without an
// owner.
var errLastOwner = errors.New("workspace must have at least one owner")

// lockOtherOwner locks the workspace's owner rows and fails with errLastOwner
// when memberID is its only owner. Taken before any member row lock, it makes
// two owners losing their role at once apply in turn, so the second sees the
// first's change and keeps the last owner.
func lockOtherOwner(ctx context.Context, q *db.Queries, workspaceID, memberID pgtype.UUID) error {
	owners, err := q.LockWorkspaceOwners(ctx, workspaceID)
	if err != nil {
		return err
	}
	for _, id := range owners {
		if id == memberID && len(owners) == 1 {
			return errLastOwner
		}
	}
	return nil
}

// guestAgentView is all of an agent a guest is shown: enough to render its
// name and avatar on the comments it wrote.
func guestAgentView(a AgentResponse) AgentResponse {
	return AgentResponse{
		ID:                    a.ID,
		WorkspaceID:           a.WorkspaceID,
		Name:                  a.Name,
		AvatarURL:             a.AvatarURL,
		ArchivedAt:            a.ArchivedAt,
		RuntimeConfig:         map[string]any{},
		ConversationStarters:  []AgentConversationStarter{},
		CustomArgs:            []string{},
		InvocationTargets:     []AgentInvocationTargetDTO{},
		Skills:                []AgentSkillSummary{},
		DisabledRuntimeSkills: []DisabledRuntimeSkill{},
	}
}

func visibleProjectIDs(hidden projectaccess.Hidden, ids []string) []string {
	if hidden.Empty() {
		return ids
	}
	visible := make([]string, 0, len(ids))
	for _, id := range ids {
		if parsed, err := util.ParseUUID(id); err == nil && hidden.CanSeeProject(parsed) {
			visible = append(visible, id)
		}
	}
	return visible
}
