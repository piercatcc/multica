"use client";

import { Button } from "@multica/ui/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { useWorkspacePaths } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import type { AppAccountScope } from "@multica/core/types";
import { AgentAvatarStack } from "../../agents/components/agent-avatar-stack";
import { useT } from "../../i18n";
import { useAppCategoryLabel } from "../hooks/use-app-category-label";
import type { DirectoryApp } from "../lib/directory";
import { AppCard } from "./app-card";
import { AppStatusLabel } from "./app-status-label";

export interface DirectoryCardHandlers {
  onConnect: (app: DirectoryApp, scope: AppAccountScope) => void;
}

/** What a card for an unused app says under its name. */
export type SetUpDetail = "category" | "connect";

/** An app in use: where its account stands, whose it is, and what to do or who uses it. */
export function DirectoryCard({
  app,
  handlers,
  detail,
  namePending,
}: {
  app: DirectoryApp;
  handlers: DirectoryCardHandlers;
  detail?: SetUpDetail;
  /** The catalog that names the app has not loaded yet. */
  namePending?: boolean;
}) {
  const { t } = useT("settings");
  const paths = useWorkspacePaths();
  const { getActorName } = useActorName();

  if (!app.inUse) return <SetUpCard app={app} detail={detail} namePending={namePending} />;

  const scopeLine = t(($) => $.connected_apps.hub.scope_personal);
  const hasAction = !!app.action && app.action.kind !== "set_up";
  // With nothing to do, the trailing slot shows the agents behind the app.
  const using = app.agentIds.length > 0;
  const agentIds = using ? app.agentIds : (app.request?.agent_ids ?? []);
  const agents = agentIds.map((id) => getActorName("agent", id)).join(", ");
  const usage = using
    ? t(($) => $.connected_apps.hub.used_by, { agents })
    : t(($) => $.connected_apps.hub.wanted_by, { agents });

  return (
    <AppCard
      slug={app.slug}
      name={app.name}
      namePending={namePending}
      logo={app.entry?.logo}
      href={paths.appDetail(app.slug)}
      meta={
        app.status
          ? <AppStatusLabel status={app.status} detail={scopeLine} />
          : <span className="truncate">{scopeLine}</span>
      }
      action={
        hasAction ? (
          <DirectoryAction app={app} handlers={handlers} />
        ) : agentIds.length > 0 ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  role="img"
                  tabIndex={0}
                  aria-label={usage}
                  className="inline-flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              }
            >
              <AgentAvatarStack agentIds={agentIds} />
            </TooltipTrigger>
            <TooltipContent>{usage}</TooltipContent>
          </Tooltip>
        ) : undefined
      }
    />
  );
}

export function SetUpCard({
  app,
  detail = "category",
  namePending,
}: {
  app: DirectoryApp;
  detail?: SetUpDetail;
  namePending?: boolean;
}) {
  const { t } = useT("settings");
  const paths = useWorkspacePaths();
  const categoryLabel = useAppCategoryLabel();
  const method = app.entry?.connect_method;
  const connect =
    method === "key"
      ? t(($) => $.connected_apps.hub.connect_key)
      : method === "oauth"
        ? t(($) => $.connected_apps.hub.connect_oauth)
        : undefined;
  const category = categoryLabel.entry(app.entry);
  const text = detail === "connect" ? (connect ?? category) : (category ?? connect);
  return (
    <AppCard
      slug={app.slug}
      name={app.name}
      namePending={namePending}
      logo={app.entry?.logo}
      href={paths.appDetail(app.slug)}
      meta={text ? <span className="truncate">{text}</span> : undefined}
    />
  );
}

function DirectoryAction({ app, handlers }: { app: DirectoryApp; handlers: DirectoryCardHandlers }) {
  const { t } = useT("settings");
  const action = app.action;
  if (!action || action.kind === "set_up") return null;
  if (action.kind === "connect") {
    return (
      <Button
        size="xs"
        variant={action.reconnect ? "default" : "outline"}
        onClick={() => handlers.onConnect(app, action.scope)}
      >
        {action.reconnect ? t(($) => $.connected_apps.hub.reconnect) : t(($) => $.connected_apps.hub.connect)}
      </Button>
    );
  }
  return null;
}
