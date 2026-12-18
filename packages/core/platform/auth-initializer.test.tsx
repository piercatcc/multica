/**
 * @vitest-environment jsdom
 */
import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { setApiInstance } from "../api";
import { configStore } from "../config";
import { daemonCommands } from "../runtimes/commands";
import {
  createAuthStore,
  registerAuthStore,
  useAuthStore,
} from "../auth";
import type { StorageAdapter, User, Workspace } from "../types";
import { workspaceKeys } from "../workspace/queries";
import {
  registerDraftCleanup,
  __clearDraftCleanupRegistryForTest,
} from "../drafts/cleanup-registry";
import { AuthInitializer } from "./auth-initializer";

const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../logger")>();
  return { ...actual, createLogger: () => logger };
});

vi.mock("../analytics", () => ({
  captureSignupSource: vi.fn(),
  identify: vi.fn(),
  initAnalytics: vi.fn(),
  resetAnalytics: vi.fn(),
}));

const fakeUser = {
  id: "user-1",
  name: "Alice",
  email: "alice@example.com",
  avatar_url: null,
} as User;

const fakeWorkspaces = [{ id: "ws-1", slug: "acme" }] as Workspace[];

function makeStorage(initial: Record<string, string> = {}): StorageAdapter & {
  snapshot: () => Record<string, string>;
} {
  const values = { ...initial };
  return {
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value;
    },
    removeItem: (key) => {
      delete values[key];
    },
    keys: () => Object.keys(values),
    snapshot: () => ({ ...values }),
  };
}

function makeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getConfig: vi.fn().mockResolvedValue({}),
    loginLocal: vi.fn().mockResolvedValue({ token: "fresh", user: fakeUser }),
    listWorkspaces: vi.fn().mockResolvedValue(fakeWorkspaces),
    setToken: vi.fn(),
    ...overrides,
  } as unknown as ApiClient;
}

function makeApiWithConfigResponse(config: unknown): ApiClient {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(config))));
  const configApi = new ApiClient("https://api.example.test");
  return makeApi({ getConfig: () => configApi.getConfig() });
}

function renderInitializer({
  api,
  storage = makeStorage({ multica_token: "token-1" }),
  cookieAuth = false,
}: {
  api: ApiClient;
  storage?: StorageAdapter;
  cookieAuth?: boolean;
  platform?: "desktop" | "web";
}) {
  const onLogin = vi.fn();
  const onLogout = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  setApiInstance(api);
  registerAuthStore(
    createAuthStore({ api, storage, onSessionExpired: onLogout }),
  );

  const result = render(
    <QueryClientProvider client={queryClient}>
      <AuthInitializer
        cookieAuth={cookieAuth}
        onLogin={onLogin}
        storage={storage}
      >
        <div>child</div>
      </AuthInitializer>
    </QueryClientProvider>,
  );

  return { ...result, onLogin, onLogout, queryClient };
}

beforeEach(() => {
  vi.clearAllMocks();
  configStore.setState({
    daemonConfigStatus: "loading",
    daemonSetupTarget: "unknown",
    daemonServerUrl: "",
    daemonAppUrl: "",
  });
  __clearDraftCleanupRegistryForTest();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("AuthInitializer recovery", () => {
  it("keeps self-host commands available when an older API omits the target", async () => {
    renderInitializer({ api: makeApiWithConfigResponse({
      daemon_server_url: " https://api.example.com/// ",
      daemon_app_url: "https://app.example.com/",
    }) });

    await waitFor(() => {
      expect(configStore.getState().daemonConfigStatus).toBe("ready");
    });
    const config = configStore.getState();
    expect(config.daemonSetupTarget).toBe("self_host");
    const commands = daemonCommands({
      status: config.daemonConfigStatus,
      target: config.daemonSetupTarget,
      serverUrl: config.daemonServerUrl,
      appUrl: config.daemonAppUrl,
    });
    expect(commands).toMatchObject({
      status: "ready",
      setupCmd: "multica setup self-host --server-url https://api.example.com --app-url https://app.example.com",
    });
    if (commands.status !== "ready") throw new Error("expected self-host commands");
    expect(commands.tokenCmd).toContain("server_url https://api.example.com");
    expect(commands.tokenCmd).toContain("app_url https://app.example.com");
    expect(commands.tokenCmd).not.toContain("multica.ai");
  });

  it.each([
    { name: "both URLs absent", response: {} },
    { name: "app URL absent", response: { daemon_server_url: "https://api.example.com" } },
    { name: "server URL absent", response: { daemon_app_url: "https://app.example.com" } },
    {
      name: "blank server URL",
      response: { daemon_server_url: " / ", daemon_app_url: "https://app.example.com" },
    },
    {
      name: "blank app URL",
      response: { daemon_server_url: "https://api.example.com", daemon_app_url: "  " },
    },
    {
      name: "malformed server URL",
      response: { daemon_server_url: {}, daemon_app_url: "https://app.example.com" },
    },
    {
      name: "malformed app URL",
      response: { daemon_server_url: "https://api.example.com", daemon_app_url: 123 },
    },
    ...["unknown", "future_target", null].map((target) => ({
      name: `explicit target ${JSON.stringify(target)}`,
      response: {
        daemon_setup_target: target,
        daemon_server_url: "https://api.example.com",
        daemon_app_url: "https://app.example.com",
      },
    })),
    {
      name: "unreadable config",
      response: {
        cdn_domain: 123,
        daemon_server_url: "https://api.example.com",
        daemon_app_url: "https://app.example.com",
      },
    },
  ])("keeps commands unavailable for $name", async ({ response }) => {
    renderInitializer({ api: makeApiWithConfigResponse(response) });
    await waitFor(() => {
      expect(configStore.getState().daemonConfigStatus).toBe("ready");
    });
    const config = configStore.getState();
    expect(config.daemonSetupTarget).toBe("unknown");
    expect(daemonCommands({
      status: config.daemonConfigStatus,
      target: config.daemonSetupTarget,
      serverUrl: config.daemonServerUrl,
      appUrl: config.daemonAppUrl,
    })).toEqual({ status: "unknown" });
  });

  it("honors an explicit Cloud target even when both URLs are present", async () => {
    renderInitializer({ api: makeApiWithConfigResponse({
      daemon_setup_target: "cloud",
      daemon_server_url: "https://api.example.com",
      daemon_app_url: "https://app.example.com",
    }) });
    await waitFor(() => {
      expect(configStore.getState().daemonConfigStatus).toBe("ready");
    });
    expect(configStore.getState().daemonSetupTarget).toBe("cloud");
  });

  it("keeps setup unavailable until a delayed config response confirms the target", async () => {
    let resolveConfig!: (config: Awaited<ReturnType<ApiClient["getConfig"]>>) => void;
    const getConfig = vi.fn(() => new Promise<Awaited<ReturnType<ApiClient["getConfig"]>>>(
      (resolve) => { resolveConfig = resolve; },
    ));
    renderInitializer({ api: makeApi({ getConfig }) });
    expect(configStore.getState().daemonConfigStatus).toBe("loading");
    expect(configStore.getState().daemonSetupTarget).toBe("unknown");
    await act(async () => resolveConfig({
      cdn_domain: "",
      daemon_setup_target: "self_host",
      daemon_server_url: "https://api.example.com",
      daemon_app_url: "https://app.example.com",
    }));
    expect(configStore.getState()).toMatchObject({
      daemonConfigStatus: "ready",
      daemonSetupTarget: "self_host",
      daemonServerUrl: "https://api.example.com",
      daemonAppUrl: "https://app.example.com",
    });
  });

  it("exposes config failure and recovers the setup target on the existing retry", async () => {
    vi.useFakeTimers();
    const getConfig = vi.fn()
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockResolvedValue({ daemon_setup_target: "cloud" });
    renderInitializer({ api: makeApi({ getConfig }) });
    await act(async () => {
      await Promise.resolve();
    });
    expect(configStore.getState().daemonConfigStatus).toBe("error");
    expect(configStore.getState().daemonSetupTarget).toBe("unknown");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(getConfig).toHaveBeenCalledTimes(2);
    expect(configStore.getState()).toMatchObject({
      daemonConfigStatus: "ready",
      daemonSetupTarget: "cloud",
    });
  });

  it("publishes the API origin used by persisted attachment links", async () => {
    const api = makeApi({
      getConfig: vi.fn().mockResolvedValue({
        attachment_public_url: "https://api.example.test",
      }),
    });
    renderInitializer({ api });

    await waitFor(() => {
      expect(configStore.getState().attachmentPublicUrl).toBe("https://api.example.test");
    });
  });

  it("does not retry a failed local sign-in until asked, then restores the token", async () => {
    const loginLocal = vi.fn().mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue({ token: "new", user: fakeUser });
    const api = makeApi({ loginLocal });
    const storage = makeStorage();
    renderInitializer({ api, storage });
    await waitFor(() => expect(useAuthStore.getState().status).toBe("recovering"));
    act(() => window.dispatchEvent(new Event("online")));
    expect(loginLocal).toHaveBeenCalledOnce();
    act(() => useAuthStore.getState().retryAuthentication());
    await waitFor(() => expect(useAuthStore.getState().status).toBe("authenticated"));
    expect(storage.getItem("multica_token")).toBe("new");
    expect(api.setToken).toHaveBeenCalledWith("new");
    expect(loginLocal).toHaveBeenCalledTimes(2);
  });

  it("uses a browser cookie and never persists a local bearer in web storage", async () => {
    const storage = makeStorage({ multica_token: "stale" });
    const api = makeApi();
    renderInitializer({ api, cookieAuth: true, storage });
    await waitFor(() => expect(useAuthStore.getState().status).toBe("authenticated"));
    expect(storage.getItem("multica_token")).toBeNull();
    expect(api.setToken).not.toHaveBeenCalled();
  });

  it("does not invalidate a verified desktop session when workspace loading fails", async () => {
    const listWorkspaces = vi
      .fn()
      .mockRejectedValue(new TypeError("network unavailable"));
    const api = makeApi({ listWorkspaces });
    const { onLogout, queryClient } = renderInitializer({ api });

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe("authenticated");
      expect(
        queryClient.getQueryState(workspaceKeys.list())?.status,
      ).toBe("error");
    });
    expect(useAuthStore.getState().user).toEqual(fakeUser);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("publishes web auth independently when workspace loading fails", async () => {
    const listWorkspaces = vi
      .fn()
      .mockRejectedValue(new TypeError("backend restarting"));
    const api = makeApi({ listWorkspaces });
    const { onLogout, queryClient } = renderInitializer({
      api,
      cookieAuth: true,
      platform: "web",
    });

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe("authenticated");
      expect(queryClient.getQueryState(workspaceKeys.list())?.status).toBe(
        "error",
      );
    });
    expect(useAuthStore.getState().user).toEqual(fakeUser);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("keeps retrying app config until it loads", async () => {
    vi.useFakeTimers();
    const getConfig = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockRejectedValueOnce(new TypeError("still unavailable"))
      .mockResolvedValue({ feature_flags: { recovered: true } });
    const api = makeApi({ getConfig });
    renderInitializer({ api });

    await act(async () => {
      await Promise.resolve();
    });
    expect(getConfig).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(getConfig).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getConfig).toHaveBeenCalledTimes(3);
  });

  // A → 401 → B, where B shares a workspace with A so the post-login stale-tab
  // validator prunes nothing. B must find none of A's client state. What
  // exactly gets cleared is pinned in platform/session-cleanup.test.ts; this
  // asserts the 401 is wired to it at all.
  it("erases the previous user's client state when a live session is rejected", async () => {
    const shared = "acme";
    const storage = makeStorage({
      multica_token: "token-1",
      "multica_comment_drafts:acme": '{"issue-1":"A private draft"}',
      multica_tabs: '[{"path":"/acme/issues/secret"}]',
    });
    const resetInMemory = vi.fn();
    registerDraftCleanup({
      storageKey: "multica_comment_drafts",
      workspaceScoped: true,
      resetInMemory,
    });
    const api = makeApi({
      listWorkspaces: vi
        .fn()
        .mockResolvedValue([{ id: "ws-1", slug: shared }] as Workspace[]),
    });
    const { queryClient } = renderInitializer({ api, storage });

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe("authenticated");
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(workspaceKeys.list())).toHaveLength(1);
    });
    queryClient.setQueryData(["issues", "ws-1"], [{ id: "i-1" }]);

    act(() => {
      useAuthStore.getState().sessionExpired();
    });

    await waitFor(() => {
      expect(queryClient.getQueryData(["issues", "ws-1"])).toBeUndefined();
    });
    expect(storage.snapshot()).toEqual({});
    expect(resetInMemory).toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
  });

});
