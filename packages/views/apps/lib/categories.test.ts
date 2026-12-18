// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AppCatalogEntry } from "@multica/core/types";
import { formatCategoryName, groupAppsByCategory, knownCategory, normalizeCategory } from "./categories";

const app = (slug: string, entry: Partial<AppCatalogEntry> = {}) => ({
  slug,
  entry: { slug, name: slug, curated: false, ...entry },
});

describe("app categories", () => {
  it("recognizes categories provided by remote MCP and Feishu", () => {
    expect(normalizeCategory("Design")).toBe("design");
    expect(knownCategory(app("mobbin", { category: "design" }).entry)).toBe("design");
    expect(knownCategory(app("feishu", { category: "collaboration" }).entry)).toBe("collaboration");
  });

  it("title-cases the provider's lowercase names and keeps acronyms and its own casing", () => {
    expect(formatCategoryName("artificial intelligence")).toBe("Artificial Intelligence");
    expect(formatCategoryName("ai web scraping")).toBe("AI Web Scraping");
    expect(formatCategoryName("phone & sms")).toBe("Phone & SMS");
    expect(formatCategoryName("sales & crm")).toBe("Sales & CRM");
    expect(formatCategoryName("web search and research")).toBe("Web Search and Research");
    expect(formatCategoryName("e-commerce for ai/ml")).toBe("E-commerce for AI/ML");
    expect(formatCategoryName(" the model  context protocol ")).toBe("The Model Context Protocol");
    expect(formatCategoryName("Developer Tools & DevOps")).toBe("Developer Tools & DevOps");
  });

  it("sorts categories by size, keeps curated and sizeable ones and puts the rest in Other", () => {
    const { groups, categoryOf } = groupAppsByCategory([
      app("a", { category: "AI & Machine Learning" }),
      app("b", { category_id: "ai-machine-learning" }),
      app("c", { category: "Design" }),
      app("d", { category: "Wi-Fi Management" }),
      app("e", { category: "Space Exploration" }),
      app("f", { category: "space exploration" }),
      app("g", { category: "Space Exploration" }),
      app("h", { category: "ai agents" }),
      app("i", { category: "ai agents" }),
      app("j", { category: "ai agents" }),
      app("k", { category: "databases" }),
      app("l"),
      { slug: "remote" },
    ]);
    expect(groups.map((g) => [g.key, g.slugs.length])).toEqual([
      ["name:ai_agents", 3],
      ["name:space_exploration", 3],
      ["ai_ml", 2],
      ["design", 1],
      ["other", 4],
    ]);
    expect(groups[1]!.name).toBe("Space Exploration");
    expect(categoryOf.get("d")).toBe("other");
    expect(categoryOf.get("k")).toBe("other");
  });
});
