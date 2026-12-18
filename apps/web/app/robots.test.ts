// @vitest-environment node
import { expect, it } from "vitest";
import robots from "./robots";

it("allows public documentation and excludes workspace pages", () => {
  expect(robots().rules).toEqual({ userAgent: "*", disallow: "/", allow: "/docs/" });
  expect(robots().sitemap).toBeUndefined();
});
