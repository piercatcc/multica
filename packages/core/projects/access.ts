import type { Project } from "../types";

// Mirrors the server (canManageProjectAccess in project_member.go). The caller
// already sees the project, which on a private one means being a member: a
// role opens nothing by itself.
//
// Owners and admins manage access. On a private project so does the one
// member the server names as its manager: the lead when that is a person,
// otherwise the creator, otherwise the longest-standing member. A lead may be
// an agent or nobody, so the lead alone does not say who that is.
//
// Anyone may set the lead of a workspace-visible project, so leading one
// grants nothing; making it private takes an owner/admin.
export function canManageProjectAccess(
  project: Pick<Project, "lead_type" | "lead_id" | "visibility">,
  userId: string | null | undefined,
  role: string | null | undefined,
  managerId: string | null | undefined,
): boolean {
  if (!userId || role === "guest") return false;
  if (role === "owner" || role === "admin") return true;
  if (project.visibility !== "private") return false;
  // No manager named means the answer has not loaded, or the server predates
  // the rule. A person who leads the project is its manager either way.
  const manager = managerId ?? (project.lead_type === "member" ? project.lead_id : null);
  return manager === userId;
}

// Changing the lead of a private project can change who manages its access,
// so only access managers may; elsewhere the lead stays an ordinary field.
// A guest edits no project, so it sets no lead either.
export function canChangeProjectLead(
  project: Pick<Project, "lead_type" | "lead_id" | "visibility">,
  userId: string | null | undefined,
  role: string | null | undefined,
  managerId: string | null | undefined,
): boolean {
  if (role === "guest") return false;
  return project.visibility !== "private" || canManageProjectAccess(project, userId, role, managerId);
}
