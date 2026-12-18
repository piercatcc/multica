import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { I18nProvider } from "@multica/core/i18n/react";
import type { Agent, AgentApp, AppsOverview } from "@multica/core/types";
import enCommon from "../../../locales/en/common.json";
import enAgents from "../../../locales/en/agents.json";
import enSettings from "../../../locales/en/settings.json";
import { AgentAppsTab } from "./agent-apps-tab";

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: {
    listAgentApps: vi.fn(), getAppsOverview: vi.fn(), listAppCatalog: vi.fn(), updateAgentApps: vi.fn(),
    listAgents: vi.fn(), listMembers: vi.fn(),
  },
}));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "me" } };
  return { useAuthStore: (selector: (s: typeof state) => unknown) => selector(state) };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ settings: () => "/ws/settings", apps: () => "/ws/apps" }) }));
vi.mock("@multica/core/workspace/hooks", () => ({ useActorName: () => ({ getActorName: () => "Agent" }) }));
vi.mock("../../../navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
  useNavigation: () => ({ pathname: "/ws/agents/a1", searchParams: new URLSearchParams(), hash: "" }),
  currentPath: () => "/ws/agents/a1",
}));

const apps: AgentApp[] = [
  { agent_id: "a1", toolkit_slug: "gmail", account_scope: "personal", level: "read" },
];
let overview: AppsOverview;

beforeEach(() => {
  vi.mocked(api.listAgentApps).mockResolvedValue({ apps });
  overview = {
    catalog_mode: "all", can_manage: true,
    personal: [{ id: "p-notion", toolkit_slug: "notion", status: "active", connected_at: "", last_used_at: null }],
    team: [], agent_apps: apps,
  };
  vi.mocked(api.getAppsOverview).mockImplementation(async () => overview);
  vi.mocked(api.listAppCatalog).mockResolvedValue({
    catalog_mode: "all",
    apps: [
      { slug: "gmail", name: "Gmail", curated: true },
      { slug: "notion", name: "Notion", curated: true, logo: "/icons/notion.svg" },
      { slug: "slack", name: "Slack", curated: true, recommended_scope: "team" },
      { slug: "googlecalendar", name: "Google Calendar", curated: true },
    ],
  });
  vi.mocked(api.updateAgentApps).mockImplementation(async (_id, body) => ({ apps: body.apps.map((app) => ({ ...app, agent_id: "a1" })) }));
  vi.mocked(api.listAgents).mockResolvedValue([{ id: "a1", owner_id: "me", permission_mode: "private", invocation_targets: [], archived_at: null }] as never);
  vi.mocked(api.listMembers).mockResolvedValue([{ user_id: "me", role: "member" }] as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderApps() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider locale="en" resources={{ en: { common: enCommon, agents: enAgents, settings: enSettings } }}>
        <AgentAppsTab agent={{ id: "a1", permission_mode: "private" } as Agent} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("AgentAppsTab", () => {
  it("lists connected apps and saved grants with icons, excluding unconnected catalog entries", async () => {
    overview.personal = [...overview.personal, { id: "expired-calendar", toolkit_slug: "googlecalendar", status: "expired", connected_at: "", last_used_at: null }];
    renderApps();
    await screen.findByText("Gmail");
    expect(screen.getByText(/Not connected/)).toBeVisible();
    expect(screen.getByRole("switch", { name: "Enable Gmail" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Enable Notion" })).not.toBeChecked();
    expect(screen.getByText("Notion").closest("li")?.querySelector("img")).toHaveAttribute("src", expect.stringContaining("notion"));
    expect(screen.queryByText("Google Calendar")).not.toBeInTheDocument();
    expect(screen.queryByText("Slack")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("enables the only connected source and preserves existing grants", async () => {
    const user = userEvent.setup();
    renderApps();
    await screen.findByText("Gmail");
    expect(screen.queryByRole("combobox", { name: "Account scope" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Enable Notion" }));
    await waitFor(() => expect(api.updateAgentApps).toHaveBeenCalledWith("a1", {
      apps: [
        { toolkit_slug: "gmail", account_scope: "personal", level: "read" },
        { toolkit_slug: "notion", account_scope: "personal", level: "write" },
      ],
    }));
  });

  it("revokes access by removing the app", async () => {
    const user = userEvent.setup();
    renderApps();
    await user.click(await screen.findByRole("switch", { name: "Enable Gmail" }));
    await waitFor(() => expect(api.updateAgentApps).toHaveBeenCalledWith("a1", { apps: [] }));
  });

  it("does not offer a shared account for an existing grant", async () => {
    overview.team.push({ id: "t-gmail", toolkit_slug: "gmail", status: "active", connected_at: "", last_used_at: null });
    renderApps();
    expect(await screen.findByRole("switch", { name: "Enable Gmail" })).toBeChecked();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("connects a missing account through the pre-connect notice", async () => {
    const user = userEvent.setup();
    renderApps();
    await user.click(await screen.findByRole("button", { name: "Connect yours" }));
    expect(await screen.findByRole("dialog", { name: "Connect Gmail" })).toBeVisible();
  });

  it("retains saved apps missing from the catalog and allows removing them", async () => {
    vi.mocked(api.listAppCatalog).mockResolvedValue({ catalog_mode: "custom", apps: [] });
    const user = userEvent.setup();
    renderApps();
    await user.click(await screen.findByRole("switch", { name: "Enable gmail" }));
    await waitFor(() => expect(api.updateAgentApps).toHaveBeenCalledWith("a1", { apps: [] }));
  });

  it.each(["loading", "failed"])("keeps saved grants editable and new grants disabled while the catalog is %s", async (state) => {
    if (state === "loading") vi.mocked(api.listAppCatalog).mockReturnValue(new Promise(() => {}));
    else vi.mocked(api.listAppCatalog).mockRejectedValue(new Error("offline"));
    overview.personal.push({ id: "my-gmail", toolkit_slug: "gmail", status: "active", connected_at: "", last_used_at: null });
    const user = userEvent.setup();
    renderApps();
    await screen.findByText("gmail");
    expect(screen.getByText("gmail").closest("li")).toHaveTextContent("G");
    const newGrant = screen.getByRole("switch", { name: "Enable notion" });
    expect(newGrant).toHaveAttribute("aria-disabled", "true");
    await user.click(newGrant);
    expect(api.updateAgentApps).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Enable gmail" })).not.toHaveAttribute("aria-disabled", "true"));
    await user.click(screen.getByRole("switch", { name: "Enable gmail" }));
    await waitFor(() => expect(api.updateAgentApps).toHaveBeenLastCalledWith("a1", { apps: [] }));
  });

  it("keeps the previous grant after a failed toggle and permits retry", async () => {
    vi.mocked(api.updateAgentApps).mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderApps();
    await user.click(await screen.findByRole("switch", { name: "Enable Notion" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Enable Notion" })).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByRole("switch", { name: "Enable Notion" })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Enable Notion" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Enable Notion" })).toBeChecked());
  });

  it("does not offer edits when account availability cannot be loaded", async () => {
    vi.mocked(api.getAppsOverview).mockRejectedValue(new Error("offline"));
    renderApps();
    expect(await screen.findByText("Couldn't load this agent's apps.")).toBeVisible();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("explains saved read-only access and only replaces it after confirmation", async () => {
    const user = userEvent.setup();
    renderApps();
    expect(await screen.findByText("This app still has read-only access from an earlier setup.")).toBeVisible();
    expect(api.updateAgentApps).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Allow all actions" }));
    expect(api.updateAgentApps).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Allow all actions" }));
    await waitFor(() => expect(api.updateAgentApps).toHaveBeenCalledWith("a1", {
      apps: [{ toolkit_slug: "gmail", account_scope: "personal", level: "write" }],
    }));
  });
});
