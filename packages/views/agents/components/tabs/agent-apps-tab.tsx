"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plug, User } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Switch } from "@multica/ui/components/ui/switch";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  agentAppsOptions,
  appCatalogOptions,
  appsOverviewOptions,
  useUpdateAgentApps,
  useRestoreAppAccess,
} from "@multica/core/connected-apps";
import { useWorkspacePaths } from "@multica/core/paths";
import { cn } from "@multica/ui/lib/utils";
import type {
  Agent,
  AgentApp,
  AppAccountScope,
  AppCatalogEntry,
} from "@multica/core/types";
import { appAccountStatus } from "../../../common/app-status";
import { AppLogo } from "../../../common/app-logo";
import { ConnectAppDialog } from "../../../common/connect-app-dialog";
import { SavedAppRestriction } from "../../../common/saved-app-restriction";
import { AppLink } from "../../../navigation";
import { useT } from "../../../i18n";
import { ObjectSectionEmpty } from "../../../layout/object-page";
import { useAppStatusLabel } from "../use-agent-apps";


/** Apps this agent can use and whose account each acts as.
 * Team account changes require a workspace admin. */
export function AgentAppsTab({ agent }: { agent: Agent }) {
  const { t } = useT("agents");
  const { t: ts } = useT("settings");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const appsQuery = useQuery(agentAppsOptions(wsId, agent.id));
  const overview = useQuery(appsOverviewOptions(wsId));
  const catalog = useQuery(appCatalogOptions(wsId));
  const update = useUpdateAgentApps(agent.id);
  const restore = useRestoreAppAccess();
  const statusLabel = useAppStatusLabel();
  const [connect, setConnect] = useState<{ scope: AppAccountScope; slug: string; name: string; logo?: string } | null>(null);

  const canManageTeam = overview.data?.can_manage ?? false;
  const apps = useMemo(() => (appsQuery.data ?? []).filter((app) => app.account_scope === "personal"), [appsQuery.data]);
  const appBySlug = useMemo(() => {
    const m = new Map<string, AppCatalogEntry>();
    for (const app of catalog.data?.apps ?? []) m.set(app.slug, app);
    return m;
  }, [catalog.data]);
  const visibleSlugs = useMemo(() => {
    const slugs = new Set(apps.map((app) => app.toolkit_slug));
    for (const account of overview.data?.personal ?? []) if (account.status === "active") slugs.add(account.toolkit_slug);
    return [...slugs];
  }, [apps, overview.data]);

  const save = (next: AgentApp[]) => {
    update.mutate(
      {
        apps: next.map((a) => ({
          toolkit_slug: a.toolkit_slug,
          account_scope: a.account_scope,
          level: a.level,
        })),
      },
      {
        onError: (e) => {
          toast.error(e instanceof Error && e.message ? e.message : t(($) => $.tab_body.connected_apps.save_failed_toast));
        },
      },
    );
  };
  const scopeLabel = (scope: AppAccountScope) => ts(($) => $.connected_apps.scopes[scope]);

  if (appsQuery.isLoading || overview.isLoading) {
    return <p className="text-body text-muted-foreground">{t(($) => $.tab_body.connected_apps.loading)}</p>;
  }
  if (appsQuery.isError || overview.isError) {
    return <p className="text-body text-destructive">{t(($) => $.tab_body.connected_apps.load_failed)}</p>;
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2 text-caption text-muted-foreground">
        <p className="flex items-start gap-2">
          <User className="mt-0.5 size-3.5 shrink-0" />
          <span><span className="font-medium text-foreground">{scopeLabel("personal")}</span> · {t(($) => $.tab_body.connected_apps.personal_help)}</span>
        </p>
      </div>

      {overview.data && overview.data.catalog_mode !== "all" && (
        <SavedAppRestriction kind="catalog" onRestore={canManageTeam
          ? () => restore.mutateAsync({ catalog: true }) : undefined} />
      )}

      {visibleSlugs.length === 0 ? (
        <ObjectSectionEmpty icon={Plug} description={t(($) => $.tab_body.connected_apps.empty)} />
      ) : (
        <ul className="divide-y rounded-lg border">
          {visibleSlugs.map((slug) => {
            const app = apps.find((item) => item.toolkit_slug === slug);
            const entry = appBySlug.get(slug);
            const name = entry?.name || slug;
            const scope = "personal";
            const accountStatus = appAccountStatus(overview.data, scope, slug);
            const isConnected = accountStatus === "connected";
            const canEnable = catalog.isSuccess && !!entry && entry.allowed !== false;
            const canConnect = !!app && !isConnected;
            return (
              <li key={slug} className="space-y-2 p-3">
                <div className="flex flex-wrap items-center gap-3">
                  {entry ? (
                    <AppLogo slug={slug} name={name} logo={entry.logo} className={app ? undefined : "grayscale"} />
                  ) : (
                    <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-xs bg-muted text-caption font-semibold text-muted-foreground">
                      {name.charAt(0).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0 flex-1 basis-40">
                    <p className={cn("truncate text-body font-medium", !app && "text-muted-foreground")}>{name}</p>
                    <p className={cn("mt-0.5 flex items-start gap-1 text-caption", app && !isConnected ? "text-warning" : "text-muted-foreground")}>
                      {app ? (
                        <>
                          <User className="mt-0.5 size-3 shrink-0" />
                          <span>{scopeLabel(scope)} · {statusLabel(accountStatus)}</span>
                        </>
                      ) : t(($) => $.tab_body.connected_apps.available_accounts, {
                        accounts: t(($) => $.tab_body.connected_apps.available_personal),
                      })}
                    </p>
                  </div>
                  {canConnect && (
                    <Button
                      size="xs"
                      variant={scope === "personal" && accountStatus === "not_connected" ? "default" : "outline"}
                      onClick={() => setConnect({ scope, slug, name, logo: entry?.logo })}
                    >
                      {accountStatus === "needs_reconnecting"
                        ? t(($) => $.apps_section.reconnect)
                          : t(($) => $.apps_section.connect_yours)}
                    </Button>
                  )}
                  <Switch
                    checked={!!app}
                    disabled={update.isPending || (!app && !canEnable)}
                    aria-label={t(($) => $.tab_body.connected_apps.enable, { app: name })}
                    onCheckedChange={(checked) => {
                      if (checked && canEnable) save([...apps, { agent_id: agent.id, toolkit_slug: slug, account_scope: scope, level: "write" }]);
                      else if (!checked && app) save(apps.filter((item) => item.toolkit_slug !== slug));
                    }}
                  />
                </div>
                {app?.level === "read" && (
                  <div className="w-full">
                    <SavedAppRestriction
                      kind="agent"
                      onRestore={() => update.mutateAsync({
                        apps: apps.map((a) => ({
                          toolkit_slug: a.toolkit_slug,
                          account_scope: a.account_scope,
                          level: a.toolkit_slug === slug ? "write" : a.level,
                        })),
                      }).catch((e: unknown) => {
                        throw e;
                      })}
                    />
                  </div>
                )}
                {app && (overview.data?.[scope]?.some((c) => c.toolkit_slug === slug && c.actions_blocked === true)) && (
                  <p className="w-full text-caption text-warning">{ts(($) => $.connected_apps.saved_access.account_link)}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-caption text-muted-foreground">{t(($) => $.tab_body.connected_apps.connect_hint)}</p>
        <AppLink
          href={`${paths.apps()}?tab=accounts`}
          className="inline-flex items-center gap-1.5 text-caption font-medium text-primary hover:underline"
        >
          <Plug className="size-3" />
          {t(($) => $.tab_body.connected_apps.manage_link)}
        </AppLink>
      </div>

      {connect && (
        <ConnectAppDialog
          open
          onOpenChange={(open) => {
            if (!open) setConnect(null);
          }}
          scope={connect.scope}
          slug={connect.slug}
          name={connect.name}
          logo={connect.logo}
        />
      )}

      {update.isPending && (
        <p className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
        </p>
      )}
    </div>
  );
}
