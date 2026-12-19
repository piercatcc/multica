// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./client";

afterEach(() => vi.unstubAllGlobals());

it("keeps snapshot tasks when progress is missing or malformed", async () => {
  const progress = { at: "2026-01-01T00:00:00Z", seq: 3, event: "tool_use", quiet_minutes: 5 };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([
    { id: "legacy" },
    { id: "bad", progress: { ...progress, quiet_minutes: -1 } },
    { id: "current", progress },
  ])));
  const rows = await new ApiClient("http://localhost").getAgentTaskSnapshot();
  expect(rows.map((row) => row.progress)).toEqual([undefined, undefined, progress]);
});
