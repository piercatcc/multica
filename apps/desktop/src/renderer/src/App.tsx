import { useEffect, useLayoutEffect, useMemo } from "react";
import { CoreProvider } from "@multica/core/platform";
import { pickLocale, type SupportedLocale } from "@multica/core/i18n";
import { useAuthStore } from "@multica/core/auth";
import { workspaceSlugForPath } from "@multica/core/paths";
import { useWorkspaceList } from "@multica/core/workspace";
import { ThemeProvider, useTheme } from "@multica/ui/components/common/theme-provider";
import { parseThemeMode } from "../../shared/window-chrome";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { Toaster } from "@multica/ui/components/ui/sonner";
import { DesktopAuthRecoveryPage } from "./pages/auth-recovery";
import { DesktopShell } from "./components/desktop-layout";
import { NativeContextMenu } from "./components/native-context-menu";
import { IssueWindow } from "./components/issue-window";
import {
  DESKTOP_EMERGENCY_COPY,
  resolveDesktopEmergencyLocale,
} from "./components/emergency-copy";
import { useTabStore } from "./stores/tab-store";
import { useOpenSettingsShortcut } from "./hooks/use-open-settings-shortcut";
import { useTabSelectionShortcut } from "./hooks/use-tab-selection-shortcut";
import { useWindowControlsRootMarker } from "./hooks/use-window-chrome";
import { useDaemonIPCBridge } from "./platform/daemon-ipc-bridge";
import { syncDaemonOnLogin } from "./platform/daemon-login-sync";
import { createDesktopLocaleAdapter } from "./platform/i18n-adapter";
import { AppearanceSync } from "@multica/views/common/appearance-sync";
import { MotionProvider } from "@multica/views/common/motion-provider";
import { RESOURCES } from "@multica/views/locales";
import { DiagnosticRouteReporter } from "./platform/diagnostic-route-reporter";
import { DesktopAuthSessionBridge } from "./platform/auth-session-bridge";
import { AppConnectDeepLinkBridge } from "./platform/app-connect-deep-link-bridge";
import { IssueDeepLinkBridge } from "./platform/issue-deep-link-bridge";

// BCP-47 region tags for the <html lang> attribute, mirroring
// apps/web/app/layout.tsx HTML_LANG. index.html ships a static lang="en";
// we sync it to the resolved locale at boot so screen readers announce the
// right language.
const HTML_LANG: Record<SupportedLocale, string> = {
  en: "en",
  "zh-Hans": "zh-CN",
};


/**
 * Cmd/Ctrl+W: close the active tab. When the last real tab is closed
 * (or no tabs/workspace exist — e.g. login page), close the window.
 *
 * Mounted at the App root so every renderer state — including login,
 * loading and runtime-config errors — has a working Cmd+W
 * handler. Without this, states outside the tab shell would swallow the
 * shortcut and do nothing.
 */
function useCmdWCloseTab() {
  useEffect(() => {
    return window.desktopAPI.onCloseActiveTab(() => {
      if (window.desktopAPI.windowContext?.kind === "issue") {
        window.desktopAPI.closeWindow();
        return;
      }
      const store = useTabStore.getState();
      const { activeWorkspaceSlug, byWorkspace } = store;
      if (!activeWorkspaceSlug) {
        // No workspace — nothing to close, dismiss the window.
        window.desktopAPI.closeWindow();
        return;
      }
      const group = byWorkspace[activeWorkspaceSlug];
      if (!group || group.tabs.length <= 1) {
        // Last tab (or no tabs) — close the window.
        window.desktopAPI.closeWindow();
        return;
      }
      // Multiple tabs — close the active one.
      store.closeActiveTab();
    });
  }, []);
}

function IssueWindowContent() {
  const user = useAuthStore((state) => state.user);
  const isLoading = useAuthStore((state) => state.isLoading);
  const authStatus = useAuthStore((state) => state.status);
  const context = window.desktopAPI.windowContext ?? { kind: "main" as const };

  if (context.kind !== "issue") return null;
  if (authStatus === "recovering") return <DesktopAuthRecoveryPage />;
  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <MulticaIcon mode="think" size={40} />
      </div>
    );
  }

  return user ? <IssueWindow context={context} /> : <DesktopAuthRecoveryPage />;
}

function AppContent() {
  const user = useAuthStore((s) => s.user);
  const isLoading = useAuthStore((s) => s.isLoading);
  const authStatus = useAuthStore((s) => s.status);
  const runtimeConfig = window.desktopAPI.runtimeConfig.ok
    ? window.desktopAPI.runtimeConfig.config
    : null;

  // Tell the main process which backend URL we talk to, so daemon-manager
  // can pick the matching CLI profile (server_url from ~/.multica config).
  useEffect(() => {
    if (!runtimeConfig) return;
    window.daemonAPI.setTargetApiUrl(runtimeConfig.apiUrl);
  }, [runtimeConfig]);

  // Sync token and start the daemon whenever the user logs in. The ordering
  // inside syncDaemonOnLogin is load-bearing — see that module.
  useEffect(() => {
    if (!user || !runtimeConfig) return;
    const token = localStorage.getItem("multica_token");
    if (!token) return;
    const userId = user.id;
    (async () => {
      try {
        await syncDaemonOnLogin(
          window.daemonAPI,
          runtimeConfig.apiUrl,
          token,
          userId,
        );
      } catch (err) {
        console.error("Failed to sync daemon on login", err);
      }
    })();
  }, [user, runtimeConfig]);

  const {
    workspaces,
    ready: workspaceListReady,
    unavailable: workspaceListUnavailable,
    isFetching: workspaceListRetrying,
    refetch: retryWorkspaceList,
  } = useWorkspaceList({
    enabled: !!user,
  });
  const wsCount = workspaces.length;

  // Bridge local daemon IPC status into the runtimes cache so this user's
  // own daemon flips to offline/online sub-second instead of waiting on the
  // server's 75s sweeper. Resolves wsId from the active tab so workspace
  // switches automatically rebind the subscription.
  const activeWorkspaceSlug = useTabStore((s) => s.activeWorkspaceSlug);
  const activeWsId = activeWorkspaceSlug
    ? workspaces.find((w) => w.slug === activeWorkspaceSlug)?.id
    : undefined;
  useDaemonIPCBridge(activeWsId);
  useEffect(() => {
    const slug = workspaces[0]?.slug;
    if (!user || !workspaceListReady || !slug) return;
    window.desktopAPI.reportWindowWorkspace?.(slug);
    return window.desktopAPI.onOpenWorkspacePath?.(({ path, navigate }) => {
      if (workspaceSlugForPath(path) !== slug) return;
      const tabs = useTabStore.getState();
      tabs.openTab(path, "", { activate: true });
      if (navigate) useTabStore.getState().navigateActiveSession(path);
    });
  }, [workspaceListReady, user, workspaces]);

  useLayoutEffect(() => {
    if (!workspaceListReady || !user) return;
    const slug = workspaces[0]?.slug;
    const store = useTabStore.getState();
    store.validateWorkspaceSlugs(new Set(slug ? [slug] : []));
    if (slug && store.activeWorkspaceSlug !== slug) store.switchWorkspace(slug);
  }, [workspaces, workspaceListReady, user]);


  if (authStatus === "recovering") {
    return <DesktopAuthRecoveryPage />;
  }
  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <MulticaIcon mode="think" size={40} />
      </div>
    );
  }

  if (workspaceListUnavailable || (workspaceListReady && !wsCount)) {
    return (
      <DesktopAuthRecoveryPage
        isRetrying={workspaceListRetrying}
        onRetry={() => {
          void retryWorkspaceList();
        }}
      />
    );
  }

  return user ? <DesktopShell /> : <DesktopAuthRecoveryPage />;
}

function BlockingRuntimeConfigError({
  locale,
  message,
}: {
  locale: SupportedLocale;
  message: string;
}) {
  const copy = DESKTOP_EMERGENCY_COPY[resolveDesktopEmergencyLocale(locale)];
  return (
    <div className="flex h-screen items-center justify-center bg-background p-8 text-foreground">
      <div className="max-w-xl rounded-lg border bg-card p-6 shadow-surface">
        <h1 className="text-title font-semibold">{copy.configTitle}</h1>
        <p className="mt-3 text-body text-muted-foreground">
          {copy.configDescriptionBefore}
          <code>~/.multica/desktop.json</code>
          {copy.configDescriptionAfter}
        </p>
        <pre className="mt-4 whitespace-pre-wrap rounded-md bg-muted p-3 text-caption text-muted-foreground">
          {message}
        </pre>
      </div>
    </div>
  );
}

function handleSessionExpired() {
  window.desktopAPI.reportAuthSession?.(null);
  useTabStore.getState().reset();
}

function DesktopThemeSync() {
  const { theme } = useTheme();
  useEffect(() => {
    const mode = parseThemeMode(theme);
    if (mode) window.desktopAPI.setThemeMode?.(mode);
  }, [theme]);
  return null;
}

export default function App() {
  const { version, os } = window.desktopAPI.appInfo;
  const systemLocale = window.desktopAPI.systemLocale;
  const runtimeConfigResult = window.desktopAPI.runtimeConfig;
  // The fallback keeps renderer HMR safe while a main/preload rebuild is
  // restarting Electron; packaged builds always expose windowContext.
  const windowContext =
    window.desktopAPI.windowContext ?? { kind: "main" as const };
  useCmdWCloseTab();
  // Mounted at the App root for the same reason as Cmd+W: the chord has to
  // work in every renderer state, not only inside the tab shell.
  useOpenSettingsShortcut();
  // Fixed browser-style tab selection is also owned by main so it remains
  // available while focus sits inside editors, inputs, menus, or dialogs.
  useTabSelectionShortcut();
  // Full-window overlays portal to <body>; they clear the Windows caption
  // buttons through an inset published on <html>.
  useWindowControlsRootMarker();

  // Stable identity reference so downstream effects (WS reconnect) don't
  // tear down on every parent render.
  const identity = useMemo(
    () => ({ platform: "desktop", version, os }),
    [version, os],
  );
  // Locale resolution happens once at app boot. Switching language goes
  // through window.location.reload() to avoid hydration mismatch.
  const localeAdapter = useMemo(
    () => createDesktopLocaleAdapter(systemLocale),
    [systemLocale],
  );
  const locale = useMemo(() => pickLocale(localeAdapter), [localeAdapter]);
  const resources = useMemo(
    () => ({ [locale]: RESOURCES[locale] }),
    [locale],
  );

  // Update the HTML language before the first paint.
  useLayoutEffect(() => {
    document.documentElement.lang = HTML_LANG[locale];
    window.desktopAPI.setLocale?.(locale);
  }, [locale]);

  // React to OS-level language changes detected by main on focus regain.
  // Only act when the user is following the system signal (no explicit
  // Settings choice) — otherwise their preference wins. Cross-device sync
  // for the explicit-choice case is handled inside CoreProvider.
  useEffect(() => {
    return window.desktopAPI.onSystemLocaleChanged((nextSystemLocale) => {
      if (localeAdapter.getUserChoice()) return;
      const next = pickLocale({
        ...localeAdapter,
        getSystemPreferences: () =>
          nextSystemLocale ? [nextSystemLocale] : [],
      });
      if (next === locale) return;
      localeAdapter.persist(next);
      window.location.reload();
    });
  }, [localeAdapter, locale]);

  return (
    <MotionProvider>
      <ThemeProvider>
        <DesktopThemeSync />
        <AppearanceSync />
        {runtimeConfigResult.ok ? (
          <CoreProvider
            apiBaseUrl={runtimeConfigResult.config.apiUrl}
            wsUrl={runtimeConfigResult.config.wsUrl}
            desktopLogin={window.desktopAPI.loginLocal}
            onSessionExpired={
              windowContext.kind === "main" ? handleSessionExpired : undefined
            }
            identity={identity}
            locale={locale}
            resources={resources}
            localeAdapter={localeAdapter}
          >
            <DesktopAuthSessionBridge />
            <AppConnectDeepLinkBridge />
            <NativeContextMenu />
            {windowContext.kind === "main" && <DiagnosticRouteReporter />}
            {windowContext.kind === "main" && <IssueDeepLinkBridge />}
            {windowContext.kind === "issue" ? (
              <IssueWindowContent />
            ) : (
              <AppContent />
            )}
          </CoreProvider>
        ) : (
          <BlockingRuntimeConfigError
            locale={locale}
            message={runtimeConfigResult.error.message}
          />
        )}
        <Toaster />
      </ThemeProvider>
    </MotionProvider>
  );
}
