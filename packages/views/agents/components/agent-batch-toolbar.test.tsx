// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../../locales/en/common.json";
import enAgents from "../../locales/en/agents.json";
import { toast } from "sonner";

const TEST_RESOURCES = { en: { common: enCommon, agents: enAgents } };

const updateAgentSpy = vi.hoisted(() =>
  vi.fn(async (_id: string, _patch: Record<string, unknown>) => ({})),
);
const archiveSpy = vi.hoisted(() => vi.fn(async () => ({})));
const restoreSpy = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));
vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: {
    updateAgent: updateAgentSpy,
    archiveAgent: archiveSpy,
    restoreAgent: restoreSpy,
  },
}));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspacePaths: () => ({ settings: () => "/acme/settings" }),
}));
vi.mock("../../navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  AppLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: () => <div>avatar</div>,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { AgentBatchToolbar } from "./agent-batch-toolbar";
import type { AgentListRow } from "./agents-page";

function makeAgent(
  id: string,
  ownerId: string | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    workspace_id: "ws-1",
    runtime_id: "rt-1",
    name: `Agent ${id}`,
    description: "",
    instructions: "",
    avatar_url: null,
    runtime_mode: "local" as const,
    runtime_config: {},
    max_concurrent_tasks: 1,
    owner_id: ownerId,
    archived_at: null,
    custom_args: [] as string[],
    visibility: "private" as const,
    permission_mode: "private" as const,
    invocation_targets: [] as unknown[],
    model: "claude",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    status: "idle" as const,
    skills: [] as unknown[],
    archived_by: null,
    ...overrides,
  };
}

function makeRow(
  id: string,
  ownerId: string | null,
  overrides: Record<string, unknown> = {},
): AgentListRow {
  const agent = makeAgent(id, ownerId, overrides);
  return {
    agent: agent as AgentListRow["agent"],
    runtime: null,
    presence: null,
    activity: null,
    runCount: 0,
    lastActiveDays: null,
    canManage: ownerId === "user-1",
  };
}

function renderToolbar(rows: AgentListRow[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (nextRows: AgentListRow[]) => (
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en" resources={TEST_RESOURCES}>
        <AgentBatchToolbar
          rows={nextRows}
          onClear={() => {}}
        />
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(ui(rows));
  return {
    ...view,
    rerenderRows: (nextRows: AgentListRow[]) => view.rerender(ui(nextRows)),
  };
}

beforeEach(() => {
  updateAgentSpy.mockClear();
  updateAgentSpy.mockResolvedValue({});
  vi.mocked(toast.error).mockClear();
});

describe("AgentBatchToolbar — action order", () => {
  it("renders Archive last, after the other batch actions", () => {
    // One archived + one active owned row surfaces every action at once.
    renderToolbar([
      makeRow("a", "user-1", { archived_at: "2026-01-01T00:00:00Z" }),
      makeRow("b", "user-1"),
    ]);

    // Labelled buttons in DOM order; the clear-selection button is icon-only.
    const actions = screen
      .getAllByRole("button")
      .map((b) => b.textContent?.trim())
      .filter((text): text is string => !!text);

    expect(actions).toEqual(["Restore", "Environment variables", "Archive"]);
  });
});

describe("AgentBatchToolbar — presence", () => {
  it("removes the toolbar when selection becomes empty", async () => {
    const view = renderToolbar([makeRow("a", "user-1")]);

    view.rerenderRows([]);

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Environment variables" }),
      ).not.toBeInTheDocument();
    });
  });
});
