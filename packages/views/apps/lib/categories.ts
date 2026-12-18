import type { AppCatalogEntry } from "@multica/core/types";

export const APP_CATEGORIES = ["design", "collaboration", "other", "ai_ml", "data_analytics"] as const;
export type KnownAppCategory = (typeof APP_CATEGORIES)[number];

const ALIASES: Record<string, KnownAppCategory> = {
  ai_machine_learning: "ai_ml",
  artificial_intelligence: "ai_ml",
  collaboration_communication: "collaboration",
};

const MIN_LISTED_CATEGORY = 3;

export function normalizeCategory(value: string): string {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && word !== "and")
    .join("_");
}

/** Acronyms that stay upper-case in a title-cased name. */
const UPPERCASE_WORDS = new Set([
  "3d", "ai", "api", "apis", "ats", "b2b", "bi", "ci", "cms", "crm", "erp", "gis", "hr",
  "hris", "iot", "it", "kyc", "llm", "lms", "mcp", "ml", "nlp", "ocr", "pdf", "rpa",
  "saas", "sdk", "seo", "sms", "sql", "ui", "ux", "voip", "vpn",
]);
const LOWERCASE_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "via", "with"]);

/** Title-cases a category name Multica has no label for. */
export function formatCategoryName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((word, index) => {
      // Keep the app provider's own casing ("DevOps").
      if (word !== word.toLowerCase()) return word;
      if (index > 0 && LOWERCASE_WORDS.has(word)) return word;
      const cased = word
        .split(/([-/])/)
        .map((part) => (UPPERCASE_WORDS.has(part) ? part.toUpperCase() : part))
        .join("");
      return cased.charAt(0).toUpperCase() + cased.slice(1);
    })
    .join(" ");
}

export function knownCategory(entry: AppCatalogEntry | undefined): KnownAppCategory | null {
  for (const raw of [entry?.category_id, entry?.category]) {
    if (!raw) continue;
    const key = normalizeCategory(raw);
    const known = ALIASES[key] ?? APP_CATEGORIES.find((category) => category === key);
    if (known) return known;
  }
  return null;
}

export interface AppCategoryGroup {
  /** A known category, or `name:<normalized>` for one only the app provider names. */
  key: string;
  known: KnownAppCategory | null;
  /** the app provider's name, for categories without a translation. */
  name: string;
  slugs: string[];
}

/**
 * Sorts apps into categories: largest first, "other" last. Apps without a
 * category, or in a small one that is not curated, go to "other".
 */
export function groupAppsByCategory(
  apps: { slug: string; entry?: AppCatalogEntry }[],
): { groups: AppCategoryGroup[]; categoryOf: Map<string, string> } {
  const byKey = new Map<string, AppCategoryGroup>();
  const add = (key: string, known: KnownAppCategory | null, name: string, slug: string) => {
    const group = byKey.get(key) ?? { key, known, name, slugs: [] };
    group.slugs.push(slug);
    byKey.set(key, group);
  };
  for (const app of apps) {
    const known = knownCategory(app.entry);
    const name = app.entry?.category?.trim() ?? "";
    if (known) add(known, known, "", app.slug);
    else if (name) add(`name:${normalizeCategory(name)}`, null, name, app.slug);
    else add("other", "other", "", app.slug);
  }
  for (const group of [...byKey.values()]) {
    if (group.known || group.slugs.length >= MIN_LISTED_CATEGORY) continue;
    byKey.delete(group.key);
    for (const slug of group.slugs) add("other", "other", "", slug);
  }
  const groups = [...byKey.values()].sort(
    (a, b) =>
      Number(a.key === "other") - Number(b.key === "other") ||
      b.slugs.length - a.slugs.length ||
      a.key.localeCompare(b.key),
  );
  const categoryOf = new Map<string, string>();
  for (const group of groups) for (const slug of group.slugs) categoryOf.set(slug, group.key);
  return { groups, categoryOf };
}
