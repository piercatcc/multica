import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Agent } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { api } from "@multica/core/api";
import {
  AgentChannelsSection,
} from "../../agents/components/agent-channels-section";
import { ChannelsTab } from "./channels-tab";
import { ChannelConnectDialog } from "./channel-connect-dialog";

const state = vi.hoisted(() => ({
  role: "admin",
  member: true,
  search: "tab=channels",
  replace: vi.fn(),
  open: vi.fn(),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({
    role: state.role,
    userId: "user-1",
    member: state.member ? { role: state.role } : null,
  }),
}));
vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1", name: "Acme" }),
  useWorkspacePaths: () => ({
    agentDetail: (id: string) => `/acme/agents/${id}`,
  }),
}));
vi.mock("../../navigation/context", async (original) => ({
  ...(await original<typeof import("../../navigation/context")>()),
  useNavigation: () => ({
    pathname: "/acme/settings",
    searchParams: new URLSearchParams(state.search),
    replace: state.replace,
    push: vi.fn(),
  }),
}));
vi.mock("../../platform", () => ({ openExternal: state.open }));
vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: ({ actorId }: { actorId: string }) => (
    <span data-testid={`avatar-${actorId}`} />
  ),
}));
vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: Object.fromEntries(
    [
      "listLarkInstallations",
      "listWeixinInstallations",
      "beginWeixinLogin",
      "pollWeixinLogin",
      "cancelWeixinLogin",
      "deleteLarkInstallation",
      "deleteWeixinInstallation",
      "listAgents",
      "beginLarkInstall",
      "getLarkInstallStatus",
    ].map((name) => [name, vi.fn()]),
  ),
}));

const agent = {
  id: "agent-1",
  name: "Mika",
  owner_id: "user-1",
  archived_at: null,
} as Agent;
const otherAgent = {
  ...agent,
  id: "agent-2",
  name: "Support",
  owner_id: "user-2",
};
const active = {
  id: "i1",
  workspace_id: "ws-1",
  agent_id: agent.id,
  status: "active",
};
const listing = (installations: unknown[] = []) => ({
  configured: true,
  install_supported: true,
  installations,
});

function show(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return {
    ...renderWithI18n(
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
    ),
    qc,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "admin";
  state.member = true;
  state.search = "tab=channels";
  for (const name of [
    "listLarkInstallations",
    "listWeixinInstallations",
  ] as const) {
    vi.mocked(api[name]).mockResolvedValue(listing() as never);
  }
  vi.mocked(api.listAgents).mockResolvedValue([agent, otherAgent]);
  vi.mocked(api.beginLarkInstall).mockResolvedValue({
    session_id: "s1",
    qr_code_url: "https://accounts.feishu.cn/example",
    expires_in_seconds: 300,
    poll_interval_seconds: 2,
  });
});

describe("agent messaging channels", () => {
  it.each([
    ["feishu", "open.feishu.cn", "Manage in Feishu"],
    ["lark", "open.larksuite.com", "Manage in Lark"],
    [undefined, "open.feishu.cn", "Manage in Feishu"],
  ])(
    "keeps management available for an existing %s bot",
    async (region, host, label) => {
      vi.mocked(api.listLarkInstallations).mockResolvedValue({
        ...listing([{ ...active, app_id: "cli_a&b", region }]),
        install_supported: false,
      } as never);
      show(<AgentChannelsSection agent={agent} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Manage Lark" }),
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: label }));
      expect(state.open).toHaveBeenCalledWith(`https://${host}/app/cli_a%26b`);
    },
  );

  it("offers a single Add action and an empty state when no channel is connected", async () => {
    show(<AgentChannelsSection agent={agent} />);
    expect(
      await screen.findByText("No messaging channels connected"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add" })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Add messaging channel" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("does not claim no channels are connected while a platform failed to load", async () => {
    vi.mocked(api.listLarkInstallations).mockRejectedValue(
      new Error("offline"),
    );
    show(<AgentChannelsSection agent={agent} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Lark");
    expect(screen.queryByText("No messaging channels connected")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Add" })).toHaveLength(1);
  });

  it("does not offer management to someone without workspace membership", async () => {
    state.member = false;
    const { container } = show(<AgentChannelsSection agent={agent} />);
    expect(
      screen.queryByRole("button", { name: "Add" }),
    ).toBeNull();
    expect(container).toBeEmptyDOMElement();
    expect(api.listLarkInstallations).not.toHaveBeenCalled();
  });
  it("hides the empty section from a member who cannot manage the agent", async () => {
    state.role = "member";
    const { container } = show(<AgentChannelsSection agent={otherAgent} />);
    await waitFor(() =>
      expect(api.listLarkInstallations).toHaveBeenCalled(),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("gives an agent owner Feishu and WeChat", async () => {
    state.role = "member";
    show(<AgentChannelsSection agent={agent} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: /^Feishu$/ }),
    ).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: /^WeChat$/ }),
    ).toBeEnabled();
  });

  it("updates Lark from waiting to connected when inbound evidence arrives", async () => {
    vi.mocked(api.listLarkInstallations).mockResolvedValue(
      listing([{ ...active, app_id: "cli_mika" }]) as never,
    );
    const { qc } = show(<AgentChannelsSection agent={agent} />);
    expect(
      await screen.findByText("Waiting for first message"),
    ).toBeInTheDocument();
    qc.setQueryData(
      ["lark", "ws-1", "installations"],
      listing([
        {
          ...active,
          app_id: "cli_mika",
          first_message_received_at: "2026-11-10T00:00:00Z",
        },
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByText("Waiting for first message")).toBeNull(),
    );
    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  it.each(["lark", "weixin"] as const)(
    "confirms %s disconnect and preserves the connection on failure",
    async (channel) => {
      if (channel === "weixin") state.role = "member";
      const methods = {
        lark: ["listLarkInstallations", "deleteLarkInstallation"],
        weixin: ["listWeixinInstallations", "deleteWeixinInstallation"],
      } as const;
      const [list, remove] = methods[channel];
      vi.mocked(api[list]).mockResolvedValue(listing([active]) as never);
      vi.mocked(api[remove])
        .mockRejectedValueOnce(new Error("Disconnect failed"))
        .mockResolvedValueOnce(undefined);
      show(<AgentChannelsSection agent={agent} />);
      fireEvent.click(await screen.findByRole("button", { name: /^Manage / }));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Disconnect" }),
      );
      const dialog = await screen.findByRole("alertdialog");
      expect(api[remove]).not.toHaveBeenCalled();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Disconnect" }),
      );
      await waitFor(() =>
        expect(api[remove]).toHaveBeenCalledWith("ws-1", "i1"),
      );
      await waitFor(() =>
        expect(
          within(dialog).getByRole("button", { name: "Disconnect" }),
        ).toBeEnabled(),
      );
      expect(dialog).toBeInTheDocument();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Disconnect" }),
      );
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    },
  );
});


describe("shared connection dialog", () => {
  it("shows the WeChat QR to the agent owner and cancels it on close", async () => {
    state.role = "member";
    const login = {
      id: "login-1",
      status: "wait",
      qr_code_url: "https://weixin.qq.com/test-qr",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    };
    vi.mocked(api.beginWeixinLogin).mockResolvedValue(login);
    vi.mocked(api.pollWeixinLogin).mockResolvedValue(login);
    vi.mocked(api.cancelWeixinLogin).mockResolvedValue(undefined);
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <ChannelConnectDialog
          agents={[agent]}
          initialAgent={agent}
          initialChannel="weixin"
          open={open}
          onOpenChange={setOpen}
        />
      );
    }
    show(<Harness />);
    const platform = await screen.findByRole("button", { name: "WeChat" });
    await waitFor(() => expect(platform).toBeEnabled());
    fireEvent.click(platform);
    await screen.findByTitle("WeChat connection QR code");
    expect(api.beginWeixinLogin).toHaveBeenCalledWith("ws-1", agent.id);
    expect(screen.queryByRole("button", { name: "Connect WeChat" })).toBeNull();
    // The footer's Close; the header's icon button shares the name.
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.cancelWeixinLogin).toHaveBeenCalledWith("ws-1", login.id);
  });

  it("offers only Feishu for new connections while international Lark is disabled", async () => {
    show(
      <ChannelConnectDialog
        agents={[agent]}
        initialAgent={agent}
        initialChannel="lark"
        open
        onOpenChange={vi.fn()}
      />,
    );
    const feishu = await screen.findByRole("button", { name: "Feishu" });
    await waitFor(() => expect(feishu).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Lark" })).toBeNull();
    expect(
      screen.queryByRole("option", { name: "Lark (International)" }),
    ).toBeNull();
    fireEvent.click(feishu);
    await waitFor(() =>
      expect(api.beginLarkInstall).toHaveBeenCalledWith(
        "ws-1",
        "agent-1",
        "feishu",
      ),
    );
  });

});

describe("workspace overview", () => {
  it("links each connected agent to their channels, and redirects old detail links", async () => {
    state.search = "tab=channels&integration=lark";
    vi.mocked(api.listLarkInstallations).mockResolvedValue(
      listing([active]) as never,
    );
    show(<ChannelsTab />);
    expect(await screen.findByRole("link", { name: "Mika" })).toHaveAttribute(
      "href",
      "/acme/agents/agent-1?view=channels",
    );
    expect(state.replace).toHaveBeenCalledWith("/acme/settings?tab=channels");
    expect(screen.queryByText("Who can connect")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(2);
  });

  it("reports failed reads as unavailable and keeps a retry control", async () => {
    vi.mocked(api.listLarkInstallations).mockRejectedValue(
      new Error("offline"),
    );
    show(<ChannelsTab />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Status unavailable",
    );
    expect(
      screen.getByRole("button", { name: "Scan again" }),
    ).toBeInTheDocument();
  });
});
