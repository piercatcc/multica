import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import enIssues from "@multica/views/locales/en/issues.json";
import enLayout from "@multica/views/locales/en/layout.json";
import type { ReactNode } from "react";

const { state, authState } = vi.hoisted(() => {
  const state = { authenticated: true, ready: true };
  return {
    state,
    authState: () => ({
      status: state.authenticated ? "authenticated" : "unauthenticated",
      user: state.authenticated ? { id: "user-1" } : null,
    }),
  };
});
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector: (value: ReturnType<typeof authState>) => unknown) => selector(authState()),
    { getState: authState },
  ),
}));
vi.mock("@multica/core/workspace", () => ({
  useWorkspaceList: () => ({ ready: state.ready, workspaces: [{ slug: "acme" }, { slug: "other" }] }),
}));
const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error } }));

import { IssueDeepLinkBridge } from "./issue-deep-link-bridge";
import { getActiveTab, useTabStore } from "@/stores/tab-store";

let receive: ((url: string) => void) | undefined;
const unsubscribe = vi.fn();
const subscribe = vi.fn((callback: (url: string) => void) => {
  receive = callback;
  return unsubscribe;
});
const ui = (children: ReactNode = <IssueDeepLinkBridge />) => (
  <I18nProvider locale="en" resources={{ en: { issues: enIssues, layout: enLayout } }}>
    {children}
  </I18nProvider>
);
const link = (path: string, origin = "https://tasks.example") =>
  `multica://open/issue?url=${encodeURIComponent(origin + path)}`;

beforeEach(() => {
  vi.clearAllMocks();
  state.authenticated = true;
  state.ready = true;
  receive = undefined;
  Object.defineProperty(window, "desktopAPI", {
    configurable: true,
    value: {
      runtimeConfig: { ok: true, config: { appUrl: "https://tasks.example" } },
      onIssueOpen: subscribe,
    },
  });
  useTabStore.getState().reset();
  useTabStore.getState().switchWorkspace("acme");
});

describe("IssueDeepLinkBridge", () => {
  it("leaves links in main's queue until sign-in and membership are ready", () => {
    state.authenticated = false;
    const { rerender } = render(ui());
    expect(subscribe).not.toHaveBeenCalled();
    state.authenticated = true;
    state.ready = false;
    rerender(ui());
    expect(subscribe).not.toHaveBeenCalled();
    state.ready = true;
    rerender(ui());
    expect(subscribe).toHaveBeenCalled();
  });

  it("ignores a cross-workspace issue link", () => {
    const { unmount } = render(ui());
    act(() => receive!(link("/other/issues/OTH-2#comment-c1")));
    expect(useTabStore.getState().activeWorkspaceSlug).toBe("acme");
    expect(getActiveTab(useTabStore.getState())?.url).toBe("/acme/issues");
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("navigates an existing issue tab to the new comment", () => {
    const slug = "acme";
    const oldPath = `/${slug}/issues/ACM-42#comment-old`;
    const newPath = `/${slug}/issues/ACM-42#comment-new`;
    useTabStore.getState().openTab(oldPath, "", { activate: true });
    const existing = getActiveTab(useTabStore.getState())!;
    const tabCount = useTabStore.getState().byWorkspace[slug]!.tabs.length;
    render(ui());

    act(() => receive!(link(newPath)));

    const current = getActiveTab(useTabStore.getState())!;
    expect(current.id).toBe(existing.id);
    expect(current.url).toBe(newPath);
    expect(current.history.stack[current.history.index]).toBe(newPath);
    expect(useTabStore.getState().byWorkspace[slug]!.tabs).toHaveLength(tabCount);
  });

  it("opens a chat session by link, reusing the open chat tab without adding another", () => {
    const chatLink = (path: string) =>
      `multica://open/chat?url=${encodeURIComponent(`https://tasks.example${path}`)}`;
    useTabStore.getState().openTab("/acme/chat?session=s-old", "", { activate: true });
    const chatTab = getActiveTab(useTabStore.getState())!;
    useTabStore.getState().openTab("/acme/issues/ACM-1", "", { activate: true });
    const tabCount = useTabStore.getState().byWorkspace.acme!.tabs.length;
    render(ui());

    act(() => receive!(chatLink("/acme/chat?session=s-new")));
    act(() => receive!(chatLink("/acme/chat?session=s-new")));

    const current = getActiveTab(useTabStore.getState())!;
    expect(current.id).toBe(chatTab.id);
    expect(current.url).toBe("/acme/chat?session=s-new");
    expect(useTabStore.getState().byWorkspace.acme!.tabs).toHaveLength(tabCount);
  });

  it("reports another instance without navigating", () => {
    render(ui());
    const previous = getActiveTab(useTabStore.getState());
    act(() => receive!(link("/acme/issues/ACM-1", "https://other.example")));
    expect(error).toHaveBeenCalledWith(enIssues.desktop.link_other_instance);
    expect(getActiveTab(useTabStore.getState())).toBe(previous);
  });

  it("does not navigate into a workspace outside the current account", () => {
    render(ui());
    const previous = getActiveTab(useTabStore.getState());
    act(() => receive!(link("/private/issues/PRI-1")));
    expect(error).toHaveBeenCalledWith(enIssues.desktop.link_workspace_unavailable);
    expect(getActiveTab(useTabStore.getState())).toBe(previous);
  });
});
