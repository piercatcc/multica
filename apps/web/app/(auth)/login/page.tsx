"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useConfigStore } from "@multica/core/config";
import { api } from "@multica/core/api";
import { sanitizeNextUrl, useAuthStore } from "@multica/core/auth";
import { paths, resolvePostAuthDestination } from "@multica/core/paths";
import { useWorkspaceList } from "@multica/core/workspace";
import { CliAuthorizeCard, LocalSessionError, redirectToCliCallback, validateCliCallback } from "@multica/views/auth";
import { useT } from "@multica/views/i18n";
import { CliCallbackError } from "@/features/auth/cli-callback-error";

function Entry() {
  const router = useRouter();
  const params = useSearchParams();
  const { t } = useT("auth");
  const user = useAuthStore((s) => s.user);
  const allowPrivateIps = useConfigStore((s) => s.allowPrivateCliCallback);
  const configStatus = useConfigStore((s) => s.configStatus);
  const callback = params.get("cli_callback");
  const state = params.get("cli_state") ?? "";
  const next = sanitizeNextUrl(params.get("next"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { workspaces, ready, unavailable, refetch } = useWorkspaceList({ enabled: !!user });
  useEffect(() => {
    if (!user || callback !== null || !ready || !workspaces.length) return;
    router.replace(next && !next.startsWith("/login") ? next : resolvePostAuthDestination(workspaces));
  }, [callback, next, ready, router, user, workspaces]);

  if (!user) return null;
  if (callback !== null) {
    if (!validateCliCallback(callback, { allowPrivateIps })) {
      if ((configStatus === "idle" || configStatus === "loading") && validateCliCallback(callback, { allowPrivateIps: true })) return null;
      return <CliCallbackError />;
    }
    const authorize = async () => {
      if (busy) return;
      setBusy(true);
      setError(undefined);
      try {
        const { token } = await api.issueCliToken();
        if (!token) throw new Error("Missing CLI token");
        redirectToCliCallback(callback, token, state);
      } catch {
        setError(t(($) => $.errors.cli_auth_failed));
        setBusy(false);
      }
    };
    return (
      <div className="flex min-h-svh items-center justify-center">
        <CliAuthorizeCard
          email={user.email}
          callbackUrl={callback}
          loading={busy}
          error={error}
          onAuthorize={authorize}
          secondaryLabel={t(($) => $.cli.cancel)}
          onSecondaryAction={() => router.replace(paths.root())}
        />
      </div>
    );
  }
  return unavailable || (ready && !workspaces.length)
    ? <LocalSessionError onRetry={() => void refetch()} />
    : null;
}

export default function Page() {
  return <Suspense fallback={null}><Entry /></Suspense>;
}
