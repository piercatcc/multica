"use client";

import type { ReactNode } from "react";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { useT } from "../i18n";
import { DragStrip } from "../platform";

export function LocalSessionError({ onRetry }: { onRetry?: () => void }) {
  const { t } = useT("auth");
  return (
    <div className="flex min-h-svh flex-col">
      <DragStrip />
      <div role="alert" className="m-auto flex max-w-md flex-col items-center gap-4 p-6 text-center">
        <MulticaIcon size={48} />
        <h1 className="text-title font-semibold">{t(($) => $.desktop.recovery.title)}</h1>
        <p className="text-body text-muted-foreground">{t(($) => $.desktop.recovery.description)}</p>
        {onRetry && <Button onClick={onRetry}>{t(($) => $.desktop.recovery.retry)}</Button>}
      </div>
    </div>
  );
}

export function LocalSession({ children }: { children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const retry = useAuthStore((s) => s.retryAuthentication);
  if (status === "authenticating") {
    return (
      <div className="flex min-h-svh flex-col">
        <DragStrip />
        <div className="m-auto"><MulticaIcon mode="think" size={40} /></div>
      </div>
    );
  }
  if (status !== "authenticated") return <LocalSessionError onRetry={retry} />;
  return children;
}
