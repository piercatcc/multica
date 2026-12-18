// @vitest-environment node
import { describe, expect, it, vi, afterEach } from "vitest";
import { DEFAULT_RUNTIME_CONFIG } from "../shared/runtime-config";
import { isLocalRenderer, localLogin } from "./local-login";

describe("local desktop authentication", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("checks the exact file or loopback dev origin", () => {
    const entry = "file:///bundle/renderer/index.html";
    expect(isLocalRenderer(entry, entry)).toBe(true);
    expect(isLocalRenderer("file:///tmp/other.html", entry)).toBe(false);
    expect(isLocalRenderer("http://localhost:5173/", "http://localhost:5173")).toBe(true);
    expect(isLocalRenderer("http://localhost:5151/", "http://localhost:5173")).toBe(false);
    expect(isLocalRenderer("https://example.com", "https://example.com")).toBe(false);
  });

  it("uses only the configured API without forwarding old credentials or redirects", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ token: "local" }));
    vi.stubGlobal("fetch", send);
    await localLogin(DEFAULT_RUNTIME_CONFIG);
    expect(send).toHaveBeenCalledWith(new URL("http://localhost:8080/auth/local"), expect.objectContaining({
      method: "POST", headers: { "X-Multica-Local": "1" }, redirect: "error",
    }));
  });

  it.each(["apiUrl", "wsUrl", "appUrl"])("refuses remote %s", async (key) => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    await expect(localLogin({ ...DEFAULT_RUNTIME_CONFIG, [key]: "http://localhost.example.com" })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
