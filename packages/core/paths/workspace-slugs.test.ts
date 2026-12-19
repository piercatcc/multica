// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { isReservedSlug } from "./reserved-slugs";
import { setWorkspaceSlugLookup, workspaceSlugForPath } from "./workspace-slugs";

afterEach(() => setWorkspaceSlugLookup(() => false));

describe("workspaceSlugForPath", () => {
  it("admits existing reserved workspaces without changing creation policy", () => {
    expect(workspaceSlugForPath("/lark/issues")).toBeNull();
    setWorkspaceSlugLookup((slug) => slug === "lark");
    expect(workspaceSlugForPath("/lark/issues?filter=mine#comment")).toBe("lark");
    expect(workspaceSlugForPath("/lark/members/member-1")).toBe("lark");
    expect(workspaceSlugForPath("/lark/attachments/file-1/preview")).toBe("lark");
    expect(isReservedSlug("lark")).toBe(true);
  });

  it.each(["/lark/bind", "/auth/callback", "/workspaces/new", "/invite/token", "/api/workspaces", "/uploads/file", "/login", "/"])("keeps %s global even with a matching membership", (path) => {
    setWorkspaceSlugLookup(() => true);
    expect(workspaceSlugForPath(path)).toBeNull();
  });

  it.each(["dingtalk", "slack", "telegram", "wecom"])("allows the retired %s prefix", (slug) => {
    expect(isReservedSlug(slug)).toBe(false);
    expect(workspaceSlugForPath(`/${slug}/issues`)).toBe(slug);
  });

  it("only preserves matching saved workspace routes", () => {
    expect(workspaceSlugForPath("/lark/issues", "lark")).toBe("lark");
    expect(workspaceSlugForPath("/lark/issues", "acme")).toBeNull();
    expect(workspaceSlugForPath("/lark/bind", "lark")).toBeNull();
    expect(workspaceSlugForPath("/acme/issues")).toBe("acme");
    expect(workspaceSlugForPath("/%broken/issues")).toBeNull();
  });
});
