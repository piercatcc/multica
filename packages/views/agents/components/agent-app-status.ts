import type { AppAccountScope } from "@multica/core/types";
import { type AppAccountStatus } from "../../common/app-status";

/** The Properties panel's Apps line scrolls to this element. */
export function agentAppsSectionId(agentId: string) {
  return `agent-apps-${agentId}`;
}

/** A personal-account app the viewer cannot run the agent with yet. */
export function needsViewerAccount(scope: AppAccountScope, status: AppAccountStatus): boolean {
  return scope === "personal" && status !== "connected";
}
