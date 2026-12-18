"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@multica/ui/components/ui/button";
import {
  resolvePostAuthDestination,
} from "@multica/core/paths";
import { workspaceListOptions } from "@multica/core/workspace/queries";
import { useNavigation } from "../navigation";
import { DragStrip } from "../platform";
import { useT } from "../i18n";

/**
 * Rendered when the workspace slug in the URL does not resolve to a workspace
 * the current user can access. Deliberately doesn't distinguish "workspace
 * doesn't exist" from "workspace exists but I'm not a member" — showing
 * either would let attackers enumerate workspace slugs.
 */
export function NoAccessPage() {
  const { t } = useT("workspace");
  const nav = useNavigation();
  const { data: workspaces = [] } = useQuery(workspaceListOptions());

  // Do not reuse an inaccessible slug for legacy deep links.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.cookie = "last_workspace_slug=; path=/; max-age=0; SameSite=Lax";
  }, []);

  // replace, not push: the failed `/<bad-slug>` URL must not stay in history,
  // or a browser Back would land the user right back on this NoAccessPage.
  const recover = () => {
    nav.replace(resolvePostAuthDestination(workspaces));
  };

  return (
    <div className="flex min-h-svh flex-col">
      <DragStrip />
      <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 pb-12 text-center">
        <div className="space-y-2">
          <h1 className="text-display-sm font-semibold tracking-tight">
            {t(($) => $.no_access.title)}
          </h1>
          <p className="max-w-md text-muted-foreground">
            {t(($) => $.no_access.description)}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button onClick={recover}>
            {t(($) => $.no_access.go_to_workspaces)}
          </Button>

        </div>
      </div>
    </div>
  );
}
