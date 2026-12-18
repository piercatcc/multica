"use client";

import { useEffect, useMemo } from "react";
import { CoreProvider } from "@multica/core/platform";
import { installUserTimingCap } from "@multica/core/diagnostics";
import { createBrowserCookieLocaleAdapter } from "@multica/core/i18n/browser";
import type { SupportedLocale } from "@multica/core/i18n";
import packageJson from "../package.json";
import { LocaleBundle } from "@/components/i18n/locale-bundle";
import { WebNavigationProvider } from "@/platform/navigation";
import { WebScrollRestorationProvider } from "@/platform/scroll-restoration";
import {
  setLoggedInCookie,
  clearLoggedInCookie,
} from "@/features/auth/auth-cookie";
import { detectWebOS } from "@/platform/client-os";
import { LocalSession } from "@multica/views/auth";
import { MotionProvider } from "@multica/views/common/motion-provider";

// Derive WebSocket URL from the page origin so self-hosted / LAN deployments
// work without an explicit runtime wsUrl. The Next.js runtime proxy handles
// /ws -> backend when the deployment keeps WebSockets same-origin.
function deriveWsUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

// Build-time version preferred (CI sets NEXT_PUBLIC_APP_VERSION to a git tag
// or sha so different deploys are distinguishable in server logs); fall back
// to the package.json version so local dev still reports something useful.
const WEB_VERSION =
  process.env.NEXT_PUBLIC_APP_VERSION || packageJson.version || "dev";


export function WebProviders({
  children,
  locale,
  apiBaseUrl,
  wsUrl,
}: {
  children: React.ReactNode;
  locale: SupportedLocale;
  apiBaseUrl?: string;
  wsUrl?: string;
}) {

  // Stable identity reference so downstream effects keyed on it don't see a
  // new object on every parent render.
  const identity = useMemo(
    () => ({ platform: "web", version: WEB_VERSION, os: detectWebOS() }),
    [],
  );
  const localeAdapter = useMemo(() => createBrowserCookieLocaleAdapter(), []);
  // React's development build never clears its render measures; see
  // installUserTimingCap.
  useEffect(() => {
    if (process.env.NODE_ENV === "development") installUserTimingCap();
  }, []);
  return (
    <MotionProvider>
      <LocaleBundle locale={locale}>
        {(resources) => (
          <CoreProvider
            apiBaseUrl={apiBaseUrl}
            wsUrl={wsUrl || deriveWsUrl()}
            cookieAuth
            onLogin={setLoggedInCookie}
            onSessionExpired={clearLoggedInCookie}
            identity={identity}
            locale={locale}
            resources={resources}
            localeAdapter={localeAdapter}
          >
            <LocalSession>
              <WebNavigationProvider>
              <WebScrollRestorationProvider>{children}</WebScrollRestorationProvider>
            </WebNavigationProvider>
            </LocalSession>
          </CoreProvider>
        )}
      </LocaleBundle>
    </MotionProvider>
  );
}
