// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./client";

afterEach(() => vi.unstubAllGlobals());

it("uses a credential-free local exchange without forwarding stale authorization", async () => {
  const send = vi.fn().mockResolvedValue(Response.json({
    token: "new-token", user: { id: "owner", email: "dev@localhost" },
  }));
  vi.stubGlobal("fetch", send);
  const api = new ApiClient("http://localhost:8080");
  api.setToken("stale");
  const login = await api.loginLocal();
  expect(login.user.id).toBe("owner");
  expect(send).toHaveBeenCalledWith("http://localhost:8080/auth/local", expect.objectContaining({
    method: "POST", redirect: "error", credentials: "include", headers: { "X-Multica-Local": "1" },
  }));
});

it.each(["https://example.test", "http://localhost.evil.invalid", "http://user@localhost", "file:///tmp/test"])(
  "rejects non-local or ambiguous targets before a request: %s", async (url) => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    await expect(new ApiClient(url).loginLocal()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  },
);

it("rejects malformed IPC responses", async () => {
  const api = new ApiClient("http://localhost");
  await expect(api.loginLocal(async () => ({ user: {}, token: "token" }))).rejects.toThrow("Invalid local user");
});
