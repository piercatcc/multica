import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "@multica/views/locales";
import Page from "./page";

const state = vi.hoisted(() => ({
  params: new URLSearchParams(), replace: vi.fn(), issueCliToken: vi.fn(), redirect: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => state.params,
  useRouter: () => ({ replace: state.replace }),
}));
vi.mock("@multica/core/config", () => ({
  useConfigStore: (select: (s: object) => unknown) => select({ allowPrivateCliCallback: false, configStatus: "ready" }),
}));
vi.mock("@multica/core/api", () => ({ api: { issueCliToken: state.issueCliToken } }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: () => ({ id: "owner", email: "dev@localhost" }),
  sanitizeNextUrl: () => null,
}));
vi.mock("@multica/core/workspace", () => ({
  useWorkspaceList: () => ({ workspaces: [{ slug: "dev" }], ready: true }),
}));
vi.mock("@multica/views/auth", async (original) => ({
  ...await original<typeof import("@multica/views/auth")>(),
  redirectToCliCallback: state.redirect,
}));

function mount(params = "") {
  state.params = new URLSearchParams(params);
  return render(<I18nProvider locale="en" resources={RESOURCES}><Page /></I18nProvider>);
}

beforeEach(() => vi.clearAllMocks());

it("opens the personal issue list with no sign-in form", () => {
  mount();
  expect(state.replace).toHaveBeenCalledWith("/dev/issues");
  expect(state.issueCliToken).not.toHaveBeenCalled();
});

it("requires an explicit click before minting the CLI token", async () => {
  state.issueCliToken.mockResolvedValue({ token: "cli-token" });
  mount("cli_callback=http://127.0.0.1:7854/callback&cli_state=state");
  expect(state.issueCliToken).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Authorize" }));
  await waitFor(() => expect(state.redirect).toHaveBeenCalledWith("http://127.0.0.1:7854/callback", "cli-token", "state"));
});

it.each(["", "https://example.com", "http://localhost.example.com", "http://192.168.0.1", "http://x@localhost"])(
  "rejects an unsafe callback %s", (callback) => {
    mount(new URLSearchParams({ cli_callback: callback }).toString());
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(state.issueCliToken).not.toHaveBeenCalled();
    expect(state.redirect).not.toHaveBeenCalled();
  },
);
