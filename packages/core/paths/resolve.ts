import type { Workspace } from "../types";
import { paths } from "./paths";

export function resolvePostAuthDestination(workspaces: Workspace[]): string {
  const first = workspaces[0];
  return first ? paths.workspace(first.slug).issues() : paths.login();
}
