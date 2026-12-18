// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ProjectSchema, EMPTY_PROJECT } from "./schemas";


describe("project access API contracts", () => {
  it("keeps old projects readable and treats unknown visibility as restricted", () => {
    expect(ProjectSchema.parse(EMPTY_PROJECT).visibility).toBe("workspace");
    expect(ProjectSchema.parse({ ...EMPTY_PROJECT, visibility: "future-scope" }).visibility).toBe("private");
    expect(ProjectSchema.parse({ ...EMPTY_PROJECT, visibility: null }).visibility).toBe("private");
  });
});
