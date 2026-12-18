// @vitest-environment node

import { describe, expect, it } from "vitest";
import { needsViewerAccount } from "./agent-app-status";

describe("needsViewerAccount", () => {
  it("flags personal-account apps the viewer has not connected or must reconnect", () => {
    expect(needsViewerAccount("personal", "not_connected")).toBe(true);
    expect(needsViewerAccount("personal", "needs_reconnecting")).toBe(true);
    expect(needsViewerAccount("personal", "connected")).toBe(false);
    expect(needsViewerAccount("team", "not_connected")).toBe(false);
  });
});
