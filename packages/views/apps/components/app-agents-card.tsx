"use client";

import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Switch } from "@multica/ui/components/ui/switch";
import { cn } from "@multica/ui/lib/utils";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { canEditAgent, useCurrentMember } from "@multica/core/permissions";
import { useUpdateAgentApps } from "@multica/core/connected-apps";
import { CLI_TOOL_LARK_CLI, resolveRuntimeCLIToolStatus, runtimeListOptions } from "@multica/core/runtimes";
import { agentListOptions } from "@multica/core/workspace/queries";
import type { Agent, AgentRuntime, AppAccountScope, AppCatalogEntry, AppsOverview } from "@multica/core/types";
import { ActorAvatar } from "../../common/actor-avatar";
import { useT } from "../../i18n";
import { agentAppsWith } from "../lib/agent-apps";
import { appAccountStatus } from "../../common/app-status";
import { AppStatusLabel } from "./app-status-label";
import { LarkAgentRuntimeStatus } from "./lark-cli-readiness";
import { ObjectSection, ObjectSectionCard, ObjectSectionEmpty } from "../../layout/object-page";

/** Every agent in the workspace, whether it uses this app, and whose account. */
export function AppAgentsCard({
  slug,
  name,
  entry,
  overview,
}: {
  slug: string;
  name: string;
  entry: AppCatalogEntry | undefined;
  overview: AppsOverview;
}) {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const agents = useQuery(agentListOptions(wsId));
  const isLarkCLI = entry?.provider === "multica_cli" || slug === "feishu";
  const runtimes = useQuery({ ...runtimeListOptions(wsId), enabled: isLarkCLI });
  const runtimeById = new Map((runtimes.data ?? []).map((rt) => [rt.id, rt]));
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const viewer = useCurrentMember(wsId);
  const isAdmin = viewer?.role === "owner" || viewer?.role === "admin";
  const live = (agents.data ?? [])
    .filter((a) => !a.archived_at)
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <ObjectSection title={t(($) => $.connected_apps.app_page.agents_title)} count={agents.data ? live.length : undefined}>
      <p className="-mt-1 text-caption text-muted-foreground">{t(($) => $.connected_apps.app_page.agents_description)}</p>
      {agents.isLoading ? (
        <ObjectSectionEmpty description={t(($) => $.connected_apps.loading)} />
      ) : live.length === 0 ? (
        <ObjectSectionEmpty description={t(($) => $.connected_apps.app_page.agents_empty)} />
      ) : (
        <ObjectSectionCard className="@container">
          {live.map((agent) => (
            <AgentAppRow
              key={agent.id}
              agent={agent}
              slug={slug}
              appName={name}
              entry={entry}
              overview={overview}
              runtime={agent.runtime_id ? runtimeById.get(agent.runtime_id) : undefined}
              canManageRuntime={
                !!agent.runtime_id &&
                (() => {
                  const rt = runtimeById.get(agent.runtime_id);
                  if (!rt || !currentUserId) return false;
                  return rt.owner_id === currentUserId || (isAdmin && rt.visibility === "public");
                })()
              }
              canEdit={canEditAgent(agent, viewer).allowed}
            />
          ))}
        </ObjectSectionCard>
      )}
    </ObjectSection>
  );
}

function AgentAppRow({
  agent,
  slug,
  appName,
  entry,
  overview,
  runtime,
  canManageRuntime,
  canEdit,
}: {
  agent: Agent;
  slug: string;
  appName: string;
  entry: AppCatalogEntry | undefined;
  overview: AppsOverview;
  runtime?: AgentRuntime;
  canManageRuntime: boolean;
  canEdit: boolean;
}) {
  const { t } = useT("settings");
  const update = useUpdateAgentApps(agent.id);
  const isCLI = entry?.provider === "multica_cli" || slug === "feishu";
  const current = overview.agent_apps.find((a) => a.agent_id === agent.id && a.toolkit_slug === slug);
  const disabled = !canEdit || update.isPending;
  const status = current ? appAccountStatus(overview, current.account_scope, slug) : null;
  const readiness = !current || !status
    ? undefined
      : status === "connected"
        ? t(($) => $.connected_apps.app_page.ready_yours)
        : t(($) => $.connected_apps.app_page.needs_yours);
  const sourceItems = {
    personal: t(($) => $.connected_apps.app_page.source_personal),
  };

  // The switch and source show the new value at once (the mutation writes it
  // into the overview); the row stays disabled until the save lands so two
  // saves of the same agent's list cannot race.
  const save = (scope: AppAccountScope | null) => {
    update.mutate(agentAppsWith(overview, agent.id, slug, scope), {
      onError: (e: unknown) => {
        toast.error(e instanceof Error && e.message ? e.message : t(($) => $.connected_apps.app_page.save_failed));
      },
    });
  };

  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <ActorAvatar actorType="agent" actorId={agent.id} size="sm" />
      <div className={isCLI ? "flex min-w-0 flex-1 flex-col gap-0.5 @lg:flex-row @lg:items-center @lg:gap-3" : "contents"}>
        <span className={cn("min-w-0 truncate text-body font-medium", isCLI ? "@lg:w-28" : "w-36 shrink-0")}>
          {agent.name}
        </span>
        <div className="min-w-0 flex-1">
          {current ? (
            <span className="text-caption text-muted-foreground">{sourceItems.personal}</span>
          ) : (
            <span className="text-caption text-muted-foreground">
              {t(($) => $.connected_apps.app_page.not_using, { app: appName })}
            </span>
          )}
        </div>
      </div>
      {status && readiness && (
        (() => {
          const tool = isCLI && runtime?.runtime_mode === "local"
            ? resolveRuntimeCLIToolStatus(runtime.metadata, CLI_TOOL_LARK_CLI)
            : null;
          const showLarkRuntimeState =
            isCLI &&
            status === "connected" &&
            !!runtime &&
            runtime.runtime_mode === "local" &&
            !!tool &&
            tool.status !== "ready" &&
            (runtime.status !== "online" ||
              tool.status === "downloading" ||
              tool.status === "verifying" ||
              tool.status === "failed");
          if (showLarkRuntimeState) {
            return (
              <LarkAgentRuntimeStatus
                runtime={runtime}
                canRetry={canManageRuntime}
                className="hidden max-w-52 shrink-0 @lg:inline-flex"
              />
            );
          }
          return (
            <AppStatusLabel
              status={status}
              label={readiness}
              className={cn("hidden max-w-48 shrink-0 text-caption", isCLI ? "@lg:inline-flex" : "md:inline-flex")}
            />
          );
        })()
      )}
      <Switch
        checked={!!current}
        disabled={disabled}
        onCheckedChange={(on) => save(on ? "personal" : null)}
        aria-label={t(($) => $.connected_apps.app_page.enable, { agent: agent.name, app: appName })}
      />
    </div>
  );
}
