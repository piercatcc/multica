export const CONNECTED_APPS_FLAG = "connected_apps";
export const PLUGINS_V1_FLAG = "plugins_v1";
export const WORKSPACE_GUESTS_FLAG = "workspace_guests";
// The 365-day range on the workspace dashboard (MUL-9490). Servers that
// support it publish it on by default; a missing key reads as off, so the
// range is never offered to a server that predates it.
export const DASHBOARD_HISTORY_365D_FLAG = "dashboard_history_365d";
// Skill visibility (MUL-6205): whether this deployment offers limiting who
// can view a skill. A missing key reads as off; an existing member list stays
// reducible either way, and the plan then decides through the
// "skill_access_members" paid feature.
export const SKILL_MEMBER_ACCESS_FLAG = "skill_member_access";
