// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  EMPTY_AGENT_FILTERS,
  type AgentListFilters,
} from "@multica/core/agents/stores";
import {
  matchesAgentSearch,
  rowMatchesFilters,
  type AgentListRow,
} from "./agents-page";

function makeRow(
  overrides: Partial<AgentListRow["agent"]> = {},
  rowOverrides: Partial<AgentListRow> = {},
): AgentListRow {
  return {
    agent: {
      id: "agent-1",
      workspace_id: "ws-1",
      runtime_id: "rt-1",
      name: "Test",
      description: "",
      instructions: "",
      avatar_url: null,
      runtime_mode: "local",
      runtime_config: {},
      max_concurrent_tasks: 1,
      owner_id: "user-1",
      archived_at: null,
      custom_args: [],
      visibility: "private",
      permission_mode: "private",
      invocation_targets: [],
      model: "claude",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      status: "idle",
      skills: [],
      archived_by: null,
      ...overrides,
    },
    runtime: null,
    presence: null,
    activity: null,
    runCount: 0,
    lastActiveDays: null,
    canManage: false,
    ...rowOverrides,
  };
}

describe("rowMatchesFilters — runtime and availability", () => {
  const noFilters = EMPTY_AGENT_FILTERS;

  it("availability filter: both must pass (AND)", () => {
    const onlineAgent = makeRow(
      { permission_mode: "public_to", invocation_targets: [{ target_type: 'workspace', target_id: '' }] },
      { presence: { availability: "online" } as AgentListRow["presence"] },
    );
    const offlineAgent = makeRow(
      { permission_mode: "public_to", invocation_targets: [{ target_type: 'workspace', target_id: '' }] },
      { presence: { availability: "offline" } as AgentListRow["presence"] },
    );
    const filters: AgentListFilters = {
      ...noFilters,
      availability: ["online"],
    };
    expect(rowMatchesFilters(onlineAgent, filters)).toBe(true);
    expect(rowMatchesFilters(offlineAgent, filters)).toBe(false);
  });

  it("runtimes filter: both must pass (AND)", () => {
    const localAgent = makeRow(
      { permission_mode: "private", runtime_id: "rt-local" },
    );
    const cloudAgent = makeRow(
      { permission_mode: "private", runtime_id: "rt-cloud" },
    );
    const filters: AgentListFilters = {
      ...noFilters,
      runtimes: ["rt-local"],
    };
    expect(rowMatchesFilters(localAgent, filters)).toBe(true);
    expect(rowMatchesFilters(cloudAgent, filters)).toBe(false);
  });

});

describe("matchesAgentSearch", () => {
  const reviewer = makeRow({
    name: "PR Reviewer",
    description: "Reviews pull requests before merge",
  });
  const chinese = makeRow({ name: "审核助手", description: "代码审查" });
  const noDescription = makeRow({ name: "Docs Bot", description: "" });

  it("matches every row while the query is empty or whitespace", () => {
    expect(matchesAgentSearch(reviewer, "")).toBe(true);
    expect(matchesAgentSearch(reviewer, "   ")).toBe(true);
  });

  it("matches the name, ignoring case and surrounding spaces", () => {
    expect(matchesAgentSearch(reviewer, "  reviewer ")).toBe(true);
    expect(matchesAgentSearch(reviewer, "PR REV")).toBe(true);
    expect(matchesAgentSearch(reviewer, "deploy")).toBe(false);
  });

  it("matches the description", () => {
    expect(matchesAgentSearch(reviewer, "pull requests")).toBe(true);
    expect(matchesAgentSearch(noDescription, "pull")).toBe(false);
  });

  it("matches Chinese names and descriptions by pinyin", () => {
    expect(matchesAgentSearch(chinese, "shenhe")).toBe(true);
    expect(matchesAgentSearch(chinese, "shzs")).toBe(true);
    expect(matchesAgentSearch(chinese, "daima")).toBe(true);
    expect(matchesAgentSearch(chinese, "fabu")).toBe(false);
  });
});
