import { useMemo } from "react";
import {
  NavigationProvider,
  type LinkClickIntent,
  type NavigationAdapter,
} from "@multica/views/navigation";
import { workspaceSlugForPath } from "@multica/core/paths";
import {
  useTabStore,
  getActiveTab,
  splitTabUrl,
  useActiveTabUrl,
} from "@/stores/tab-store";
import { parseIssueWindowPath } from "../../../shared/issue-window";

function requireRuntimeAppUrl(scope: string): string {
  const runtimeConfig = window.desktopAPI.runtimeConfig;
  if (!runtimeConfig.ok) {
    throw new Error(
      `Invariant violated: ${scope} rendered before App accepted runtime config`,
    );
  }
  return runtimeConfig.config.appUrl;
}

function outsideWorkspace(path: string): boolean {
  const slug = workspaceSlugForPath(path);
  return !slug || slug !== useTabStore.getState().activeWorkspaceSlug;
}

/**
 * Execute a content link (the `multica:navigate` event fired by the shared
 * editor/markdown link handler) with the disposition the click resolved to:
 * a plain click navigates in place — the same thing a plain click means on
 * every other internal link — and modifier clicks open a background or
 * foreground tab.
 *
 * Ignore links outside the current workspace.
 */
export function routeContentLinkPath(
  path: string,
  disposition: LinkClickIntent = "push",
): void {
  const store = useTabStore.getState();
  const slug = workspaceSlugForPath(path);
  if (!slug || slug !== store.activeWorkspaceSlug) return;
  if (disposition === "push") {
    const active = getActiveTab(store);
    if (active && active.url === path) return;
    if (tryRouteToPinnedNewTab(path)) return;
    store.navigateActiveSession(path);
    return;
  }
  // Empty seed title — the tab bar derives the real title from the URL and
  // cache; a raw path would flash before that resolves.
  store.openTab(path, "", { activate: disposition === "foreground-tab" });
}

/**
 * A desktop deep link (an issue or a chat session) explicitly targets its URL,
 * including a new comment or the chat session to select.
 */
export function routeIssueDeepLinkPath(path: string): void {
  const store = useTabStore.getState();
  const slug = workspaceSlugForPath(path);
  if (!slug) return;
  if (slug !== store.activeWorkspaceSlug) return;
  store.openTab(path, "", { activate: true });
  // Ordinary opens restore a reused tab's view. A deep link must also apply
  // this address after deduplication, through the session's history flow.
  useTabStore.getState().navigateActiveSession(path);
}

/**
 * Intercept pushes originating in a pinned tab and force them into a new
 * tab. Returns `true` if the navigation was redirected (caller should NOT
 * proceed). Pathname-only changes (search / hash / same-page state) are
 * allowed through so pinned filter / drawer / form-state interactions
 * still work — see RFC §3 D2a (FINAL: any pathname change → new tab) and
 * D2b (FINAL: same pathname → allowed in pinned tab).
 *
 * Dedupe is preserved (D4a): `openTab` activates an existing tab with the
 * same resourceKey if one exists, otherwise creates a new one. The
 * newly-focused tab is activated foreground — a pinned-tab push is an
 * explicit user action, not a background cmd+click, so the focus follows.
 */
function tryRouteToPinnedNewTab(path: string): boolean {
  const store = useTabStore.getState();
  const active = getActiveTab(store);
  if (!active?.pinned) return false;

  const currentPathname = splitTabUrl(active.url).pathname;
  const newPathname = splitTabUrl(path).pathname;
  if (currentPathname === newPathname) return false;

  store.openTab(path, "", { activate: true });
  return true;
}

/**
 * Navigation provider for the whole desktop shell — sidebar, search dialog,
 * modals and the page tree inside the single
 * RouterProvider (there is no per-tab provider anymore; the active session's
 * URL is the location for everyone).
 *
 * MUL-4741 invariant 1: none of these operations touch the router. They
 * mutate tab sessions in the store; the Coordinator reconciles the single
 * router to the active session URL with a navigation token.
 */
export function DesktopNavigationProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const appUrl = requireRuntimeAppUrl("DesktopNavigationProvider");
  // The active session's url IS the location. Primitive subscription: this
  // only re-renders when the active url actually changes.
  const activeUrl = useActiveTabUrl();
  const location = useMemo(() => {
    const url = activeUrl ?? "/";
    const { pathname, suffix } = splitTabUrl(url);
    const hashIdx = suffix.indexOf("#");
    const search = hashIdx === -1 ? suffix : suffix.slice(0, hashIdx);
    const hash = hashIdx === -1 ? "" : suffix.slice(hashIdx);
    return { pathname, search, hash };
  }, [activeUrl]);

  const adapter: NavigationAdapter = useMemo(
    () => ({
      push: (path: string) => {
        const store = useTabStore.getState();
        const active = getActiveTab(store);
        if (active && active.url === path) return;
        if (outsideWorkspace(path)) return;
        if (tryRouteToPinnedNewTab(path)) return;
        store.navigateActiveSession(path);
      },
      replace: (path: string) => {
        if (outsideWorkspace(path)) return;
        useTabStore.getState().navigateActiveSession(path, { replace: true });
      },
      back: () => {
        useTabStore.getState().goBack();
      },
      forward: () => {
        useTabStore.getState().goForward();
      },
      // The active tab's virtual history, same source the shell's back button
      // reads. A tab opened straight onto a destination sits at index 0 and
      // has nothing behind it.
      canGoBack: () => {
        const active = getActiveTab(useTabStore.getState());
        return (active?.history.index ?? 0) > 0;
      },
      pathname: location.pathname,
      searchParams: new URLSearchParams(location.search),
      // The tab's URL is the only place the fragment survives on desktop: the
      // renderer's own `window.location` is the packaged file:// page.
      hash: location.hash,
      openInNewTab: (
        path: string,
        title?: string,
        opts?: { activate?: boolean },
      ) => {
        if (outsideWorkspace(path)) return;
        const store = useTabStore.getState();
        store.openTab(path, title ?? "", { activate: opts?.activate });
      },
      openIssueInNewWindow: (path: string, title: string) => {
        if (!parseIssueWindowPath(path)) return;
        void window.desktopAPI.openIssueWindow({ path, title });
      },
      getShareableUrl: (path: string) => `${appUrl}${path}`,
    }),
    [appUrl, location],
  );

  return <NavigationProvider value={adapter}>{children}</NavigationProvider>;
}
