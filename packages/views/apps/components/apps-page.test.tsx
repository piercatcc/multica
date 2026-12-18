import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { AppRequest, AppsOverview } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { AppsPage } from "./apps-page";

vi.mock("@multica/core/api", () => ({ api: {
  getAppsOverview: vi.fn(), listAppCatalog: vi.fn(), listAgents: vi.fn(), listMembers: vi.fn(),
  updateAppSettings: vi.fn(), requestTeamApp: vi.fn(), connectApp: vi.fn(), listAppRequests: vi.fn(),
  getPersonalAppImpact: vi.fn(), getTeamAppImpact: vi.fn(), deletePersonalAppConnection: vi.fn(), dismissTeamAppRequests: vi.fn(),
} }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1", name: "Acme", slug: "acme" }),
  useWorkspacePaths: () => ({ apps: () => "/acme/apps", appDetail: (slug: string) => `/acme/apps/${slug}` }),
}));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({
    getActorName: (_type: string, id: string) => `Name ${id}`,
    getActorInitials: () => "N",
    getActorAvatarUrl: () => null,
  }),
}));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "me" } };
  return { useAuthStore: (selector: (s: typeof state) => unknown) => selector(state) };
});
const appAvailability = vi.hoisted(() => ({ available: true }));
vi.mock("../../common/use-connected-apps-available", () => ({ useConnectedAppsAvailable: () => appAvailability.available }));

let overview: AppsOverview;
const nav = { search: "" };
const replace = vi.fn();
const push = vi.fn();

/** The scrolling content beside the directory's navigation. */
const content = () => document.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
const firstGrid = () => within(content()).getAllByRole("list")[0]!;
const directoryNav = () => screen.getByRole("navigation", { name: "Apps" });
const navLink = (name: RegExp) => within(directoryNav()).getByRole("link", { name });

beforeEach(() => {
  appAvailability.available = true;
  nav.search = "";
  overview = {
    catalog_mode: "all", can_manage: false,
    team: [],
    personal: [{ id: "p-notion", toolkit_slug: "notion", status: "active", connected_at: "", last_used_at: null }],
    agent_apps: [
      { agent_id: "a1", toolkit_slug: "notion", account_scope: "personal", level: "write" },
      { agent_id: "a1", toolkit_slug: "gmail", account_scope: "personal", level: "write" },
      { agent_id: "a2", toolkit_slug: "slack", account_scope: "personal", level: "write" },
    ],
  };
  vi.mocked(api.getAppsOverview).mockImplementation(async () => overview);
  vi.mocked(api.listAppCatalog).mockResolvedValue({ catalog_mode: "all", apps: [
    { slug: "gmail", name: "Gmail", curated: true },
    { slug: "notion", name: "Notion", curated: true },
    { slug: "slack", name: "Slack", curated: true },
    { slug: "linear", name: "Linear", category: "Issues", curated: true },
  ] });
  vi.mocked(api.listAgents).mockResolvedValue([
    { id: "a1", name: "Support", owner_id: "me", permission_mode: "private", invocation_targets: [], archived_at: null },
    { id: "a2", name: "Triage", owner_id: "me", permission_mode: "private", invocation_targets: [], archived_at: null },
  ] as never);
  vi.mocked(api.listMembers).mockResolvedValue([{ user_id: "me", role: "member" }] as never);
  vi.mocked(api.requestTeamApp).mockResolvedValue(undefined as never);
  vi.mocked(api.listAppRequests).mockResolvedValue({ requests: [] } as never);
  vi.mocked(api.dismissTeamAppRequests).mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// Re-renders with the new search on navigation, like the web and desktop routers.
function RoutedAppsPage({ search }: { search: string }) {
  const [current, setCurrent] = useState(search);
  useEffect(() => setCurrent(search), [search]);
  const adapter: NavigationAdapter = {
    back: vi.fn(), pathname: "/acme/apps",
    push: (url) => {
      push(url);
      setCurrent(url.split("?")[1] ?? "");
    },
    replace: (url) => {
      replace(url);
      setCurrent(url.split("?")[1] ?? "");
    },
    searchParams: new URLSearchParams(current), hash: "", getShareableUrl: (p) => p,
  };
  return (
    <NavigationProvider value={adapter}>
      <AppsPage />
    </NavigationProvider>
  );
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (search: string) => (
    <QueryClientProvider client={client}>
      <RoutedAppsPage search={search} />
    </QueryClientProvider>
  );
  const view = renderWithI18n(tree(nav.search));
  return { ...view, client, navigate: (search: string) => view.rerender(tree(search)) };
}

describe("AppsPage", () => {
  it("groups apps in use, puts the ones needing attention first and counts them", async () => {
    renderPage();
    await waitFor(() =>
      expect(within(firstGrid()).getAllByRole("link").map((l) => l.textContent))
        .toEqual(["Gmail", "Slack", "Notion"]),
    );
    const list = firstGrid();
    expect(navLink(/^Needs attention/)).toHaveTextContent("2");
    expect(navLink(/^In use/)).toHaveAttribute("aria-current", "page");
    expect(within(list!).getByRole("link", { name: "Notion" })).toHaveAttribute("href", "/acme/apps/notion");
    // A card with nothing to do names its agents in place of an action.
    expect(within(list!).getAllByRole("img", { name: /^Used by / }).map((el) => el.getAttribute("aria-label")))
      .toEqual(["Used by Name a1"]);
    expect(screen.getByRole("heading", { name: "Popular in Acme" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Linear" })).toBeInTheDocument();
  });

  it("opens the connect dialog instead of starting the flow", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click((await screen.findAllByRole("button", { name: "Connect" }))[0]!);
    expect(api.connectApp).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: /Connect Gmail/ })).toBeVisible();
  });

  it("filters by search across every tab", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Linear" });
    await user.click(navLink(/^All apps/));
    await user.type(screen.getByRole("searchbox", { name: "Search apps" }), "iss");
    expect(within(firstGrid()).getAllByRole("link").map((l) => l.textContent)).toEqual(["Linear"]);
    // The navigation counts what the search leaves.
    expect(navLink(/^All apps/)).toHaveTextContent(/1$/);
    expect(navLink(/^In use/)).not.toHaveTextContent(/\d/);
  });

  it("narrows All apps to a category from the URL and names how each app connects", async () => {
    vi.mocked(api.listAppCatalog).mockResolvedValue({ catalog_mode: "all", apps: [
      { slug: "gmail", name: "Gmail", curated: true, category: "Collaboration & Communication", connect_method: "oauth" },
      { slug: "openai", name: "OpenAI", curated: false, category: "AI & Machine Learning", category_id: "ai-machine-learning", connect_method: "key" },
      { slug: "tavily", name: "Tavily", curated: false, category: "Data & Analytics", connect_method: "key" },
      { slug: "gemini", name: "Gemini", curated: false, category_id: "ai_ml", connect_method: "key" },
      { slug: "mistral", name: "Mistral", curated: false, category: "artificial intelligence", connect_method: "key" },
    ] });
    overview = { ...overview, team: [], personal: [], agent_apps: [] };
    const user = userEvent.setup();
    nav.search = "tab=all";
    renderPage();
    const tavily = await screen.findByRole("link", { name: "Tavily" });
    const categories = within(directoryNav()).getByRole("region", { name: "Categories" });
    expect(within(categories).getAllByRole("link").map((l) => l.textContent)).toEqual([
      "AI & Machine Learning3", "Collaboration & Communication1", "Data & Analytics1",
    ]);
    expect(navLink(/^All apps/)).toHaveTextContent(/5$/);
    expect(navLink(/^Featured/)).toHaveTextContent(/1$/);
    // Without a category, cards name theirs.
    expect(tavily.closest("li")).toHaveTextContent("Data & Analytics");

    await user.click(navLink(/^AI & Machine Learning/));
    expect(push).toHaveBeenLastCalledWith("/acme/apps?tab=all&category=ai_ml");
    expect(screen.getByRole("heading", { level: 2, name: /^AI & Machine Learning/ })).toHaveTextContent(/3$/);
    expect(navLink(/^AI & Machine Learning/)).toHaveAttribute("aria-current", "page");
    const list = firstGrid();
    expect(within(list).getAllByRole("link").map((l) => l.textContent)).toEqual(["OpenAI", "Gemini", "Mistral"]);
    expect(within(list).getAllByText("Uses an API key")).toHaveLength(3);

    await user.click(navLink(/^In use/));
    expect(push).toHaveBeenLastCalledWith("/acme/apps");
  });

  it("title-cases category names Multica has no label for", async () => {
    vi.mocked(api.listAppCatalog).mockResolvedValue({ catalog_mode: "all", apps: ["a", "b", "c"].map((slug) => ({
      slug, name: slug.toUpperCase(), curated: false, category: "space exploration",
    })) });
    overview = { ...overview, team: [], personal: [], agent_apps: [] };
    nav.search = "tab=all";
    renderPage();
    expect((await screen.findByRole("link", { name: "A" })).closest("li")).toHaveTextContent("Space Exploration");
    expect(navLink(/^Space Exploration/)).toBeInTheDocument();
  });

  it("loads more of a long catalog as the list scrolls to its end", async () => {
    let reachEnd!: () => void;
    const observe = vi.fn();
    vi.stubGlobal("IntersectionObserver", vi.fn(function Observer(callback: IntersectionObserverCallback) {
      reachEnd = () => act(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      return { observe, disconnect: vi.fn(), unobserve: vi.fn(), takeRecords: vi.fn() };
    }));
    try {
      vi.mocked(api.listAppCatalog).mockResolvedValue({ catalog_mode: "all", apps: Array.from({ length: 75 }, (_, i) => ({
        slug: `app${i}`, name: `App ${String(i).padStart(2, "0")}`, curated: false,
      })) });
      overview = { ...overview, team: [], personal: [], agent_apps: [] };
      nav.search = "tab=all";
      renderPage();
      await screen.findByRole("link", { name: "App 00" });
      expect(within(firstGrid()).getAllByRole("link")).toHaveLength(60);
      expect(screen.getByRole("heading", { level: 2, name: /^All apps/ })).toHaveTextContent(/75$/);
      reachEnd();
      expect(within(firstGrid()).getAllByRole("link")).toHaveLength(75);
      expect(observe).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not count the catalog before it arrives, and names apps in use once it does", async () => {
    let resolveCatalog!: (value: Awaited<ReturnType<typeof api.listAppCatalog>>) => void;
    vi.mocked(api.listAppCatalog).mockImplementation(() => new Promise((resolve) => { resolveCatalog = resolve; }));
    renderPage();
    // Apps in use show without the catalog, but their names come from it.
    const cards = await waitFor(() => {
      const links = within(firstGrid()).getAllByRole("link");
      expect(links).toHaveLength(3);
      return links;
    });
    expect(cards.map((l) => l.textContent)).toEqual(["gmail", "slack", "notion"]);
    expect(cards.every((l) => l.querySelector("[data-slot=skeleton]"))).toBe(true);
    expect(navLink(/^In use/)).toHaveTextContent(/3$/);
    expect(navLink(/^All apps/)).not.toHaveTextContent(/\d/);
    expect(within(directoryNav()).queryByRole("region", { name: "Categories" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Popular in Acme" })).toBeInTheDocument();

    resolveCatalog({ catalog_mode: "all", apps: [
      { slug: "gmail", name: "Gmail", curated: true },
      { slug: "notion", name: "Notion", curated: true },
      { slug: "slack", name: "Slack", curated: true },
      { slug: "linear", name: "Linear", category: "Issues", curated: true },
    ] });
    await waitFor(() => expect(navLink(/^All apps/)).toHaveTextContent(/4$/));
    expect(within(firstGrid()).getAllByRole("link").map((l) => l.textContent)).toEqual(["Gmail", "Slack", "Notion"]);
  });

  it("says when the catalog fails to load and retries it", async () => {
    vi.mocked(api.listAppCatalog).mockRejectedValueOnce(new Error("upstream"));
    const user = userEvent.setup();
    nav.search = "tab=all";
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load the app catalog.");
    expect(navLink(/^All apps/)).not.toHaveTextContent(/\d/);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Linear" })).toBeInTheDocument();
    expect(navLink(/^All apps/)).toHaveTextContent(/4$/);
  });

  it("names the view when a category link's catalog fails to load", async () => {
    vi.mocked(api.listAppCatalog).mockRejectedValueOnce(new Error("upstream"));
    nav.search = "tab=all&category=ai_ml";
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the app catalog.");
    const title = screen.getByRole("heading", { level: 2, name: /^All apps/ });
    expect(title.querySelector("[data-slot=skeleton]")).toBeNull();
  });

  it("keeps the loaded catalog when a later refresh fails", async () => {
    nav.search = "tab=all";
    const { client } = renderPage();
    await screen.findByRole("link", { name: "Linear" });
    vi.mocked(api.listAppCatalog).mockRejectedValue(new Error("upstream"));
    await act(async () => { await client.invalidateQueries(); });
    await waitFor(() => expect(api.listAppCatalog).toHaveBeenCalledTimes(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Linear" })).toBeInTheDocument();
    expect(navLink(/^All apps/)).toHaveTextContent(/4$/);
    expect(within(directoryNav()).getByRole("region", { name: "Categories" })).toBeInTheDocument();
  });

  it("recovers an empty saved catalog only after an admin confirms", async () => {
    overview = { ...overview, catalog_mode: "custom", allowed_toolkits: [], can_manage: true };
    vi.mocked(api.updateAppSettings).mockImplementation(async () => {
      overview = { ...overview, catalog_mode: "all" };
      return { catalog_mode: "all", allowed_toolkits: [] };
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Show all apps" }));
    expect(api.updateAppSettings).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Show all apps" }));
    await waitFor(() => expect(api.updateAppSettings).toHaveBeenCalledWith({ catalog_mode: "all", allowed_toolkits: [] }));
    await waitFor(() => expect(screen.queryByText("A previous app list is hiding other apps.")).not.toBeInTheDocument());
  });

  it("shows members the saved catalog without a way to lift it", async () => {
    overview = { ...overview, catalog_mode: "custom", allowed_toolkits: [] };
    renderPage();
    expect(await screen.findByText("A previous app list is hiding other apps.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all apps" })).not.toBeInTheDocument();
  });

  it("reports a hosted connect return once and drops its params", async () => {
    nav.search = "app_connected=gmail&keep=1";
    renderPage();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/acme/apps?keep=1"));
  });

  it("reloads accounts when the Desktop window is focused again", async () => {
    (window as { desktopAPI?: unknown }).desktopAPI = { pickDirectory: vi.fn() };
    try {
      renderPage();
      await screen.findByRole("link", { name: "Gmail" });
      expect(api.getAppsOverview).toHaveBeenCalledTimes(1);
      fireEvent.focus(window);
      await waitFor(() => expect(api.getAppsOverview).toHaveBeenCalledTimes(2));
    } finally {
      delete (window as { desktopAPI?: unknown }).desktopAPI;
    }
  });

  it("does not reload on focus on the web, where the flow returns to this tab", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Gmail" });
    fireEvent.focus(window);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.getAppsOverview).toHaveBeenCalledTimes(1);
  });

  it("says Apps are unavailable when connected apps are disabled", () => {
    appAvailability.available = false;
    renderPage();
    expect(screen.getByText("Apps aren't available on this server.")).toBeInTheDocument();
    expect(api.getAppsOverview).not.toHaveBeenCalled();
  });
});

function connectRequest(patch: Partial<AppRequest>): AppRequest {
  return {
    id: "r1", kind: "connect", status: "pending", agent_id: "a1", issue_id: "i1", chat_session_id: null,
    approver_user_id: "me", account_scope: "personal", toolkit_slug: "linear", tool_slug: "", action_class: "read",
    summary: "", error: null, reason: null, redacted: false, expires_at: "", decided_by: null, decided_at: null,
    created_at: "", ...patch,
  } as AppRequest;
}

describe("AppsPage › Accounts", () => {
  const row = (scope: "team" | "personal", slug: string) =>
    document.querySelector(`[data-account-row="${scope}:${slug}"]`) as HTMLElement;

  beforeEach(() => {
    nav.search = "tab=accounts";
    overview = {
      ...overview,
      team: [
        { id: "t-notion", toolkit_slug: "notion", status: "expired", connected_at: "", last_used_at: null },
        { id: "t-slack", toolkit_slug: "slack", status: "active", connected_at: "", last_used_at: null },
      ],
      team_requests: [{ toolkit_slug: "linear", requested_by: ["u2"], asked_by: ["u2"], agent_ids: ["a2"], last_requested_at: "" }],
      personal: [
        { id: "p-gmail", toolkit_slug: "gmail", status: "active", connected_at: "", last_used_at: null },
        { id: "p-old", toolkit_slug: "slack", status: "revoked", connected_at: "", last_used_at: null },
      ],
    };
    vi.mocked(api.listAppRequests).mockResolvedValue({ requests: [connectRequest({})] } as never);
    vi.mocked(api.getPersonalAppImpact).mockResolvedValue({
      agents: [{ id: "a1", name: "Support", workspace_id: "ws-1", workspace_name: "Acme", running: true }],
    });
    vi.mocked(api.deletePersonalAppConnection).mockResolvedValue(undefined as never);
  });

  it("shows only personal accounts even when an older server returns team data", async () => {
    renderPage();
    expect(await screen.findByRole("region", { name: "Your accounts" })).toBeInTheDocument();
    expect(row("personal", "gmail")).toBeInTheDocument();
    expect(row("team", "notion")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask an admin" })).toBeNull();
  });

  it("disconnects after listing the agents that lose the account", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Gmail");
    await user.click(within(row("personal", "gmail")).getByRole("button", { name: "Gmail actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Disconnect" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect Gmail?" });
    await waitFor(() => expect(within(dialog).getByText("Support")).toBeInTheDocument());
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(api.deletePersonalAppConnection).toHaveBeenCalledWith("p-gmail"));
  });

  it("filters accounts by search and keeps the tab in the URL", async () => {
    nav.search = "";
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Gmail" });
    await user.click(navLink(/^Accounts/));
    expect(push).toHaveBeenLastCalledWith("/acme/apps?tab=accounts");
    await user.type(screen.getByRole("searchbox", { name: "Search apps" }), "gm");
    expect(row("personal", "gmail")).toBeInTheDocument();
    expect(row("team", "notion")).toBeNull();
    expect(navLink(/^Accounts/)).toHaveTextContent(/1$/);
  });

  it("counts accounts the search finds by slug, as the list does", async () => {
    vi.mocked(api.listAppCatalog).mockResolvedValue({ catalog_mode: "all", apps: [
      { slug: "googlecalendar", name: "Google Calendar", curated: true },
    ] });
    overview.personal = [{ id: "p-cal", toolkit_slug: "googlecalendar", status: "active", connected_at: "", last_used_at: null }];
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("region", { name: "Your accounts" }).then((yours) => within(yours).findByText("Google Calendar"));
    await user.type(screen.getByRole("searchbox", { name: "Search apps" }), "googlecalendar");
    expect(within(screen.getByRole("region", { name: "Your accounts" })).getByText("Google Calendar")).toBeInTheDocument();
    expect(navLink(/^Accounts/)).toHaveTextContent(/1$/);
  });

  it("follows the URL when it changes outside the page, e.g. the sidebar link or Back", async () => {
    const { navigate } = renderPage();
    expect(await screen.findByRole("region", { name: "Your accounts" })).toBeInTheDocument();
    navigate("");
    await waitFor(() => expect(navLink(/^In use/)).toHaveAttribute("aria-current", "page"));
    expect(screen.queryByRole("region", { name: "Your accounts" })).not.toBeInTheDocument();
    navigate("tab=accounts");
    expect(await screen.findByRole("region", { name: "Your accounts" })).toBeInTheDocument();
  });
});
