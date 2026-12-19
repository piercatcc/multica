// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./client";

afterEach(() => vi.unstubAllGlobals());

it("pins a native selection to the reported daemon", async () => {
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ supported: true, running: true, daemon_id: "host" }))
    .mockResolvedValueOnce(Response.json({ ok: true, path: "/project", basename: "project", is_git_repo: true }));
  vi.stubGlobal("fetch", send);
  const client = new ApiClient("http://localhost");
  expect(await client.localFolderStatus()).toMatchObject({ daemonId: "host", running: true });
  expect(await client.pickLocalFolder("host")).toMatchObject({ path: "/project", is_git_repo: true });
  expect(send).toHaveBeenLastCalledWith("http://localhost/api/me/local-folder?pick=1&daemon_id=host", expect.objectContaining({
    method: "POST", headers: expect.objectContaining({ "X-Multica-Local": "1" }),
  }));
});

it("fails closed on incomplete status or folder data", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ running: true }))
    .mockResolvedValueOnce(Response.json({ ok: true, path: "relative" })));
  const client = new ApiClient("http://localhost");
  expect(await client.localFolderStatus()).toMatchObject({ webPicker: false, running: false });
  expect(await client.pickLocalFolder("host")).toEqual({ ok: false, reason: "error" });
});
