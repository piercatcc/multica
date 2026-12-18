import type { Agent } from "../types";

/**
 * Mirrors `service.MikaSystemKey` on the server. Mika is identified by this
 * key and never by display name — the name is owner-editable, so a rename
 * would otherwise make the workspace look like it has no Mika.
 */
export const MIKA_SYSTEM_KEY = "mika";

export function isMikaAgent(agent: Pick<Agent, "system_key">): boolean {
  return agent.system_key === MIKA_SYSTEM_KEY;
}

/**
 * Whether the workspace may archive this agent. Mirrors the server's archive
 * guard: Mika is the one product-defined agent with a lifecycle of its own.
 */
export function isArchivableAgent(agent: Pick<Agent, "system_key">): boolean {
  return !agent.system_key || isMikaAgent(agent);
}
