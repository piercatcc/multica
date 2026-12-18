// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AppCatalogEntry, AppConnection, AppsOverview } from "@multica/core/types";
import { buildAppDirectory, matchesAppSearch } from "./directory";
import { agentAppsWith } from "./agent-apps";

function connection(slug: string, status: AppConnection["status"] = "active"): AppConnection {
  return { id: `${slug}-${status}`, toolkit_slug: slug, status, connected_at: "", last_used_at: null };
}

function overview(patch: Partial<AppsOverview> = {}): AppsOverview {
  return { catalog_mode: "all", can_manage: false, team: [], personal: [], agent_apps: [], ...patch };
}

const catalog: AppCatalogEntry[] = [
  { slug: "gmail", name: "Gmail", category: "Email", curated: true },
  { slug: "notion", name: "Notion", category: "Docs", curated: true },
  { slug: "slack", name: "Slack", category: "Chat", curated: true },
  { slug: "zendesk", name: "Zendesk", category: "Support", curated: false },
];

const build = (o: AppsOverview, extra: { viewerId?: string } = {}) =>
  buildAppDirectory({ overview: o, catalog, viewerId: extra.viewerId ?? "me" });

const slugs = (apps: { slug: string }[]) => apps.map((a) => a.slug);

describe("buildAppDirectory", () => {
  it("shows the user's connections and agents with missing personal grants", () => {
    const dir = build(overview({
      personal: [connection("notion")],
      agent_apps: [{agent_id: "a1", toolkit_slug: "gmail", account_scope: "personal", level: "read"}],
    }));
    expect(slugs(dir.inUse)).toEqual(["gmail", "notion"]);
    expect(slugs(dir.attention)).toEqual(["gmail"]);
    expect(dir.attention[0]?.action).toEqual({kind: "connect", scope: "personal", reconnect: false});
  });

  it("does not suggest using a team grant or requesting approval", () => {
    const dir = build(overview({
      team: [connection("notion")],
      agent_apps: [{agent_id: "a1", toolkit_slug: "gmail", account_scope: "team", level: "write"}],
    }));
    expect(dir.inUse).toEqual([]);
    expect(dir.attention).toEqual([]);
  });
  it("leaves out revoked accounts", () => {
    const dir = build(overview({ personal: [connection("notion", "revoked")] }));
    expect(dir.inUse).toEqual([]);
    expect(dir.attention).toEqual([]);
  });

  it("offers curated apps nobody uses as popular, and set-up for unused ones", () => {
    const dir = build(overview({ personal: [connection("notion")] }));
    expect(slugs(dir.popular)).toEqual(["gmail", "slack"]);
    expect(dir.popular[0]!.action).toEqual({ kind: "set_up" });
  });

  it("lists accounts for apps the catalog no longer shows after the catalog", () => {
    const dir = build(overview({ personal: [connection("legacy-crm")] }));
    expect(slugs(dir.all)).toEqual(["gmail", "notion", "slack", "zendesk", "legacy-crm"]);
    expect(dir.all.at(-1)!.name).toBe("legacy-crm");
  });
});

describe("matchesAppSearch", () => {
  const [gmail] = build(overview()).all;
  it.each([["", true], ["gm", true], ["GMAIL", true], ["email", true], ["notion", false]])(
    "matches %j: %s",
    (query, expected) => {
      expect(matchesAppSearch(gmail!, query)).toBe(expected);
    },
  );
});

describe("agentAppsWith", () => {
  const base = overview({
    agent_apps: [
      { agent_id: "a1", toolkit_slug: "gmail", account_scope: "personal", level: "read" },
      { agent_id: "a1", toolkit_slug: "notion", account_scope: "team", level: "write" },
      { agent_id: "a2", toolkit_slug: "slack", account_scope: "team", level: "write" },
    ],
  });

  it("keeps the agent's other apps and levels when one changes", () => {
    expect(agentAppsWith(base, "a1", "gmail", "team")).toEqual({
      apps: [
        { toolkit_slug: "notion", account_scope: "team", level: "write" },
        { toolkit_slug: "gmail", account_scope: "team", level: "read" },
      ],
    });
  });

  it("adds a new app with write access and removes one with null", () => {
    expect(agentAppsWith(base, "a2", "gmail", "personal").apps).toEqual([
      { toolkit_slug: "slack", account_scope: "team", level: "write" },
      { toolkit_slug: "gmail", account_scope: "personal", level: "write" },
    ]);
    expect(agentAppsWith(base, "a1", "notion", null).apps).toEqual([
      { toolkit_slug: "gmail", account_scope: "personal", level: "read" },
    ]);
  });
});
