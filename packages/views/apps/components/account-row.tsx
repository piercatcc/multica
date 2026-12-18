"use client";

import type { ReactNode } from "react";
import { Building2, UserRound } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import {
  useRestoreAppAccess,
} from "@multica/core/connected-apps";
import type { AppAccountScope, AppConnection, AppsOverview } from "@multica/core/types";
import {
  accountFor,
  appAccountStatus,
} from "../../common/app-status";
import { AppLogo } from "../../common/app-logo";
import { SavedAppRestriction } from "../../common/saved-app-restriction";
import { useT } from "../../i18n";
import { AccountMenu } from "./account-menu";
import { AppStatusLabel } from "./app-status-label";

/** "Team account" / "Your account" (or `label`), with the owner's icon. */
export function AccountOwner({ scope, label, detail }: { scope: AppAccountScope; label?: string; detail?: ReactNode }) {
  const { t } = useT("settings");
  const Icon = scope === "team" ? Building2 : UserRound;
  return (
    <span className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
      <Icon aria-hidden="true" className="size-3 shrink-0" />
      <span className="shrink-0">
        {label ?? (scope === "team" ? t(($) => $.connected_apps.owner.team) : t(($) => $.connected_apps.owner.personal))}
      </span>
      {detail ? <span className="truncate">· {detail}</span> : null}
    </span>
  );
}

export interface AccountRowHandlers {
  connect: (scope: AppAccountScope) => void;
  activity?: (scope: AppAccountScope) => void;
  disconnect?: (scope: AppAccountScope, connection: AppConnection) => void;
}

/**
 * One account of one app, the same everywhere it is listed: whose it is,
 * where it stands, and the one thing the viewer can do about it. Who may do
 * what follows from the owner and the viewer's role (see `accountAction`).
 */
export function AccountRow({
  scope,
  slug,
  name,
  logo,
  showLogo = false,
  overview,
  title,
  subtitle,
  connectedAction,
  on,
  className,
}: {
  scope: AppAccountScope;
  slug: string;
  name: string;
  logo?: string;
  /** Lists of apps show the app's logo; the app's own page does not. */
  showLogo?: boolean;
  overview: AppsOverview;
  title: ReactNode;
  subtitle: ReactNode;
  /** Optional action next to the account menu while connected. */
  connectedAction?: ReactNode;
  /** The agent a member's ask is for. */
  agentId?: string;
  on: AccountRowHandlers;
  className?: string;
}) {
  const { t } = useT("settings");
  const restore = useRestoreAppAccess();
  const canManage = overview.can_manage;
  const account = accountFor(overview, scope, slug);
  const status = appAccountStatus(overview, scope, slug);
  const action = status === "needs_reconnecting" ? "reconnect" : status === "connected" ? null : "connect";
  let button: ReactNode = null;
  switch (action) {
    case "connect":
    case "reconnect":
      button = (
        <Button size="xs" variant={status === "requested" || action === "reconnect" ? "default" : "outline"} onClick={() => on.connect(scope)}>
          {action === "reconnect" ? t(($) => $.connected_apps.hub.reconnect) : t(($) => $.connected_apps.hub.connect)}
        </Button>
      );
      break;
  }
  const canOpenMenu = !!account && (scope === "personal" || canManage);

  // An extra action needs the status and controls to wrap together when the
  // side panels leave too little room, even on a desktop viewport.
  const withAction = !!connectedAction;
  return (
    <div
      className={cn("px-4 py-3", withAction ? "@container flex flex-col gap-2" : "space-y-2", className)}
      data-account-row={`${scope}:${slug}`}
    >
      <div className={cn("flex items-center gap-3", withAction && "@max-lg:flex-wrap @max-lg:gap-x-1 @max-lg:gap-y-2")}>
        {showLogo && <AppLogo slug={slug} name={name} logo={logo} className="size-8 shrink-0" />}
        <div className={cn("min-w-0 flex-1 space-y-0.5", withAction && "@max-lg:basis-full")}>
          <div className="truncate text-body font-medium">{title}</div>
          {subtitle}
        </div>
        <div className={cn("min-w-0 text-caption", withAction ? "flex" : "hidden max-w-[45%] sm:flex")}>
          <AppStatusLabel status={status} />
        </div>
        <div className={cn("flex shrink-0 items-center gap-1", withAction && "ml-auto")}>
          {button}
          {status === "connected" && connectedAction}
          {canOpenMenu && on.activity && on.disconnect && (
            <AccountMenu
              label={t(($) => $.connected_apps.app_page.account_actions, { account: name })}
              onActivity={() => on.activity?.(scope)}
              onDisconnect={() => on.disconnect?.(scope, account)}
            />
          )}
        </div>
      </div>
      {!withAction && (
        <div className="text-caption sm:hidden">
          <AppStatusLabel status={status} />
        </div>
      )}
      {account?.actions_blocked && (
        <SavedAppRestriction
          kind="account"
          onRestore={scope === "personal" || canManage ? () => restore.mutateAsync({ slug, scope }) : undefined}
        />
      )}
    </div>
  );
}
