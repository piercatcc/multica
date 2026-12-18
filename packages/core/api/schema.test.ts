// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiClient, ApiError } from "./client";
import { parseWithFallback } from "./schema";
import { CreateIssueResponseSchema } from "./schemas";

// Helper: stub fetch with a single JSON response. Status defaults to 200.
function stubFetchJson(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// These tests cover the five failure modes that white-screened the desktop
// app in past incidents. The contract is: a malformed response degrades to
// an empty/safe shape, never throws into React.
describe("ApiClient schema fallback", () => {
  describe("workspace list responses", () => {
    it("reads the configured workspace and falls back on malformed lists", async () => {
      const ws = { id: "ws-1", name: "One", slug: "one", description: null, context: null, settings: {}, repos: [], issue_prefix: "ONE", avatar_url: null, created_at: "2026-01-01", updated_at: "2026-01-01" };
      const client = new ApiClient("https://api.example.test");
      stubFetchJson([ws]);
      expect(await client.listWorkspaces()).toEqual([ws]);
      stubFetchJson({ invalid: true });
      await expect(client.listWorkspaces()).resolves.toEqual([]);
    });
  });

  describe("GitHub repository import", () => {
    it("accepts attributed connections alongside legacy rows without a connector name", async () => {
      const installation = { id: "inst-1", workspace_id: "ws-1", account_login: "alice", account_type: "User", account_avatar_url: null, created_at: "2026-11-17T00:00:00Z" };
      stubFetchJson({ installations: [installation, { ...installation, id: "inst-2", account_login: "acme-org", connected_by: "Ada" }], can_manage: false });
      const response = await new ApiClient("https://api.example.test").listGitHubInstallations("ws-1");
      expect(response.installations).toEqual([installation, { ...installation, id: "inst-2", account_login: "acme-org", connected_by: "Ada" }]);
      expect(response.can_manage).toBe(false);
      expect(response.installations.every((row) => row.installation_id === undefined)).toBe(true);
    });

    it("falls back safely when installation or repository responses are malformed", async () => {
      stubFetchJson({ installations: "not-an-array", configured: true });
      const client = new ApiClient("https://api.example.test");
      await expect(client.listGitHubInstallations("ws-1")).resolves.toEqual({
        installations: [],
        configured: false,
        repository_browse_configured: false,
        can_manage: false,
      });

      stubFetchJson({ repositories: [{ id: "wrong-type" }] });
      await expect(
        client.listGitHubInstallationRepositories("ws-1", "installation-1"),
      ).resolves.toEqual({
        repositories: [],
        total_count: 0,
        next_page: null,
      });
    });

    it.each([undefined, "all", "selected", "future-selection", 42])("handles repository selection metadata safely (%s)", async (selection) => {
      stubFetchJson({ repositories: [], total_count: 0, next_page: null, repository_selection: selection });
      const client = new ApiClient("https://api.example.test");
      const response = await client.listGitHubInstallationRepositories("ws-1", "install-1");
      expect(response.repository_selection).toBe(selection === undefined ? undefined : selection === "all" || selection === "selected" ? selection : "unknown");
    });

    it.each([undefined, "desktop-nonce", 42])("accepts missing or malformed connect correlation metadata (%s)", async (connectionID) => {
      stubFetchJson({ configured: true, url: "https://github.com/apps/test/installations/new", connection_id: connectionID });
      const client = new ApiClient("https://api.example.test");
      const response = await client.getGitHubConnectURL("ws-1", { desktop: true });
      expect(response.configured).toBe(true);
      expect(response.connection_id).toBe(typeof connectionID === "string" ? connectionID : undefined);
      expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe("https://api.example.test/api/workspaces/ws-1/github/connect?desktop=1");
    });

    it("uses the unified GitHub connect endpoint", async () => {
      stubFetchJson({
        configured: true,
        url: "https://github.com/apps/multica/installations/new",
      });
      const client = new ApiClient("https://api.example.test");

      await client.getGitHubConnectURL("ws-1");

      const fetchMock = vi.mocked(fetch);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.example.test/api/workspaces/ws-1/github/connect",
        expect.any(Object),
      );
    });
  });

  describe("listTimeline", () => {
    it("falls back to an empty array when the body is null", async () => {
      stubFetchJson(null);
      const client = new ApiClient("https://api.example.test");
      const entries = await client.listTimeline("issue-1");
      expect(entries).toEqual([]);
    });

    it("falls back when the body is not an array", async () => {
      stubFetchJson({ wrong: "shape" });
      const client = new ApiClient("https://api.example.test");
      const entries = await client.listTimeline("issue-1");
      expect(entries).toEqual([]);
    });

    it("accepts a new entry type rather than crashing on enum drift", async () => {
      stubFetchJson([
        {
          type: "future_kind", // not in TS union
          id: "e-1",
          actor_type: "member",
          actor_id: "u-1",
          created_at: "2026-01-01T00:00:00Z",
        },
      ]);
      const client = new ApiClient("https://api.example.test");
      const entries = await client.listTimeline("issue-1");
      expect(entries).toHaveLength(1);
      expect(entries[0]?.type).toBe("future_kind");
    });

    // Forward-compat: when the server adds a new field to an existing
    // shape, `.loose()` lets it pass through unchanged. Without `.loose()`
    // zod 4 strips it, which would silently break a future TS type that
    // adopts the field — see schemas.ts header comment.
    it("preserves unknown fields the schema didn't list", async () => {
      stubFetchJson([
        {
          type: "comment",
          id: "e-1",
          actor_type: "member",
          actor_id: "u-1",
          created_at: "2026-01-01T00:00:00Z",
          // New server-side field not present in TimelineEntrySchema:
          future_field: { nested: "value" },
        },
      ]);
      const client = new ApiClient("https://api.example.test");
      const entries = await client.listTimeline("issue-1");
      const entry = entries[0] as unknown as Record<string, unknown>;
      expect(entry.future_field).toEqual({ nested: "value" });
    });
  });

  describe("listIssues", () => {
    it("falls back to an empty list when the response is malformed", async () => {
      // `issues` having the wrong type triggers the fallback. An object
      // with only unexpected keys would *succeed* parsing now (every
      // declared field has a default) and just pass the extras through
      // via `.loose()`, so we use a wrong-type payload here instead.
      stubFetchJson({ issues: "not-an-array", total: 0 });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listIssues();
      expect(res).toEqual({ issues: [], total: 0 });
    });
  });

  describe("listSkills", () => {
    const baseSkill = {
      id: "skill-1",
      workspace_id: "ws-1",
      name: "review-helper",
      description: "",
      config: {},
      created_by: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const skillLabel = {
      id: "label-1",
      workspace_id: "ws-1",
      resource_type: "skill",
      name: "mattpocock",
      color: "#3b82f6",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    it("falls back to an empty list when the response is malformed", async () => {
      stubFetchJson({ skills: "not-an-array" });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listSkills();
      expect(res).toEqual([]);
    });

    it.each([{ body: { skills: [] } }, { body: null }, { body: [{ id: "missing-identity" }] }])(
      "rejects malformed skill lists for absence checks while preserving rendering fallback: %j",
      async ({ body }) => {
        stubFetchJson(body);
        const client = new ApiClient("https://api.example.test");
        await expect(client.listSkills()).resolves.toEqual([]);
        stubFetchJson(body);
        await expect(client.listSkills({ requireValidResponse: true })).rejects.toThrow("Invalid skill list response");
      },
    );

    it("does not accept a defaulted 204 response as proof of absence", async () => {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(null, { status: 204 })));
      const client = new ApiClient("https://api.example.test");
      await expect(client.listSkills()).resolves.toEqual([]);
      await expect(client.listSkills({ requireValidResponse: true })).rejects.toThrow("Invalid skill list response");
    });

    it("accepts a verified empty list and older valid rows for absence checks", async () => {
      const client = new ApiClient("https://api.example.test");
      stubFetchJson([]);
      await expect(client.listSkills({ requireValidResponse: true })).resolves.toEqual([]);
      stubFetchJson([baseSkill]);
      await expect(client.listSkills({ requireValidResponse: true })).resolves.toMatchObject([{ id: "skill-1", name: "review-helper" }]);
    });

    it("treats a missing labels field as an empty array (older backends)", async () => {
      stubFetchJson([baseSkill]);
      const client = new ApiClient("https://api.example.test");
      const res = await client.listSkills();
      expect(res).toHaveLength(1);
      expect(res[0]?.id).toBe("skill-1");
      expect(res[0]?.labels).toEqual([]);
      // List parsing must not invent detail-only fields (GH #2174).
      expect(res[0]).not.toHaveProperty("content");
      expect(res[0]).not.toHaveProperty("files");
    });

    it("keeps a well-formed labels array", async () => {
      stubFetchJson([{ ...baseSkill, labels: [skillLabel] }]);
      const client = new ApiClient("https://api.example.test");
      const res = await client.listSkills();
      expect(res[0]?.labels?.map((l) => l.id)).toEqual(["label-1"]);
      expect(res[0]?.labels?.[0]?.resource_type).toBe("skill");
    });

    it("defaults visibility to the whole workspace when an older server omits it", async () => {
      stubFetchJson([baseSkill]);
      const [skill] = await new ApiClient("https://api.example.test").listSkills();
      expect(skill).toMatchObject({ visibility: "workspace", visible_to: [] });
    });

    it("keeps a member list and reads malformed visibility fields as the defaults", async () => {
      stubFetchJson([
        { ...baseSkill, visibility: "members", visible_to: ["user-2"] },
        { ...baseSkill, id: "skill-2", visibility: "team-only", visible_to: "user-2" },
        { ...baseSkill, id: "skill-3", visibility: null, visible_to: null },
      ]);
      const skills = await new ApiClient("https://api.example.test").listSkills();
      expect(skills.map((s) => [s.id, s.visibility, s.visible_to])).toEqual([
        ["skill-1", "members", ["user-2"]],
        ["skill-2", "workspace", []],
        ["skill-3", "workspace", []],
      ]);
    });

    it("catches malformed labels to [] without dropping the skill", async () => {
      stubFetchJson([{ ...baseSkill, labels: [{ nope: true }] }]);
      const client = new ApiClient("https://api.example.test");
      const res = await client.listSkills();
      expect(res).toHaveLength(1);
      expect(res[0]?.id).toBe("skill-1");
      expect(res[0]?.labels).toEqual([]);
    });
  });

  describe("getSkill / updateSkill", () => {
    const skill = {
      id: "skill-1",
      workspace_id: "ws-1",
      name: "review-helper",
      content: "# Review",
      files: [],
    };

    it("defaults the fields older servers omit", async () => {
      stubFetchJson(skill);
      await expect(new ApiClient("https://api.example.test").getSkill("skill-1")).resolves.toMatchObject({
        id: "skill-1",
        visibility: "workspace",
        visible_to: [],
      });
    });

    it("sends the access change and reads the saved member list back", async () => {
      stubFetchJson({ ...skill, visibility: "members", visible_to: ["user-2"] });
      const saved = await new ApiClient("https://api.example.test").updateSkill("skill-1", {
        visibility: "members",
        visible_to: ["user-2"],
      });
      expect(saved).toMatchObject({ visibility: "members", visible_to: ["user-2"] });
      expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({
        method: "PUT",
        body: JSON.stringify({ visibility: "members", visible_to: ["user-2"] }),
      });
    });

    it("fails instead of inventing an id-less skill from a malformed response", async () => {
      const client = new ApiClient("https://api.example.test");
      stubFetchJson({ name: "no-id" });
      await expect(client.getSkill("skill-1")).rejects.toThrow("malformed skill");
      stubFetchJson({ name: "no-id" });
      await expect(client.updateSkill("skill-1", { name: "x" })).rejects.toThrow("malformed skill");
    });
  });

  describe("getIssue", () => {
    // Unlike a list, a single issue has no safe-empty shape, and the bare
    // identifier autolink caches this result for 5 minutes. A malformed 2xx
    // must therefore fail the call instead of becoming a truthy issue with an
    // `undefined` id — and it must fail with something OTHER than an
    // ApiError 404, which `issueIdentifierOptions` maps to "no such issue".
    const validIssue = {
      id: "issue-1",
      workspace_id: "ws-1",
      number: 1,
      identifier: "MUL-1",
      title: "Existing",
      description: null,
      status: "todo",
      priority: "none",
      assignee_type: null,
      assignee_id: null,
      creator_type: "member",
      creator_id: "user-1",
      parent_issue_id: null,
      project_id: null,
      position: 0,
      start_date: null,
      due_date: null,
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-01T00:00:00Z",
    };

    it("resolves a well-formed issue, defaulting the fields older servers omit", async () => {
      stubFetchJson({ ...validIssue, unknown_field: "kept" });
      const client = new ApiClient("https://api.example.test");
      const issue = await client.getIssue("MUL-1");
      expect(issue.id).toBe("issue-1");
      expect(issue.stage).toBeNull();
      expect(issue.metadata).toEqual({});
      expect(issue.properties).toEqual({});
    });

    it("rejects a 200 body that is not a usable issue (no truthy issue with an undefined id)", async () => {
      stubFetchJson({ not: "an issue" });
      const client = new ApiClient("https://api.example.test");
      await expect(client.getIssue("MUL-1")).rejects.toThrow();
    });

    it("rejects a 200 body whose required field drifted type", async () => {
      stubFetchJson({ ...validIssue, number: "1" });
      const client = new ApiClient("https://api.example.test");
      await expect(client.getIssue("MUL-1")).rejects.toThrow();
    });

    it("does not disguise a malformed body as a 404", async () => {
      stubFetchJson({ id: "issue-1" });
      const client = new ApiClient("https://api.example.test");
      await expect(client.getIssue("MUL-1")).rejects.not.toBeInstanceOf(
        ApiError,
      );
    });

    it("still surfaces a real 404 as an ApiError so autolink can resolve to null", async () => {
      stubFetchJson({ error: "issue not found" }, 404);
      const client = new ApiClient("https://api.example.test");
      await expect(client.getIssue("TES-1")).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe("createIssue", () => {
    // The create modal decides whether to run its label-attach fallback by
    // reading `labels` off the parsed response, and treats a rejection as a
    // failed create (keep the draft, failure toast). So: a valid issue with
    // any labels shape resolves (labels absent → undefined, valid → Label[],
    // malformed → undefined), but a body that isn't a usable issue rejects
    // rather than fabricating a blank "success".
    const validIssue = {
      id: "issue-1",
      workspace_id: "ws-1",
      number: 1,
      identifier: "MUL-1",
      title: "Created",
      description: null,
      status: "todo",
      priority: "none",
      assignee_type: null,
      assignee_id: null,
      creator_type: "member",
      creator_id: "user-1",
      parent_issue_id: null,
      project_id: null,
      position: 0,
      stage: null,
      start_date: null,
      due_date: null,
      metadata: {},
      properties: {},
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-01T00:00:00Z",
    };
    const label = {
      id: "label-1",
      workspace_id: "ws-1",
      name: "bug",
      color: "#ef4444",
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-01T00:00:00Z",
    };

    it("keeps labels undefined when the backend omits the field (older backend)", async () => {
      stubFetchJson(validIssue, 201);
      const client = new ApiClient("https://api.example.test");
      const issue = await client.createIssue({ title: "Created" });
      expect(issue.id).toBe("issue-1");
      expect(issue.labels).toBeUndefined();
    });

    it.each([true, false, undefined, null, "off"])("validates the create PR override %s without breaking older responses", (value) => {
      const parsed = CreateIssueResponseSchema.parse({ ...validIssue, pr_auto_complete_disabled: value });
      expect(parsed.pr_auto_complete_disabled).toBe(typeof value === "boolean" ? value : undefined);
    });

    it("validates a well-formed labels array", async () => {
      stubFetchJson({ ...validIssue, labels: [label] }, 201);
      const client = new ApiClient("https://api.example.test");
      const issue = await client.createIssue({ title: "Created" });
      expect(issue.labels?.map((l) => l.id)).toEqual(["label-1"]);
    });

    it("degrades a null labels field to undefined so the client falls back", async () => {
      stubFetchJson({ ...validIssue, labels: null }, 201);
      const client = new ApiClient("https://api.example.test");
      const issue = await client.createIssue({ title: "Created" });
      // The issue itself still parses; only the malformed labels degrade.
      expect(issue.id).toBe("issue-1");
      expect(issue.labels).toBeUndefined();
    });

    it("degrades a labels array of the wrong element shape to undefined", async () => {
      stubFetchJson({ ...validIssue, labels: [{ nope: true }] }, 201);
      const client = new ApiClient("https://api.example.test");
      const issue = await client.createIssue({ title: "Created" });
      expect(issue.id).toBe("issue-1");
      expect(issue.labels).toBeUndefined();
    });

    it("rejects when the whole response body is not a usable issue (no fake success)", async () => {
      stubFetchJson({ not: "an issue" }, 201);
      const client = new ApiClient("https://api.example.test");
      await expect(client.createIssue({ title: "Created" })).rejects.toThrow();
    });

    it("rejects when the created issue has an empty id", async () => {
      stubFetchJson({ ...validIssue, id: "" }, 201);
      const client = new ApiClient("https://api.example.test");
      await expect(client.createIssue({ title: "Created" })).rejects.toThrow();
    });

    it("fails closed before POST when create properties are unsupported", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const client = new ApiClient("https://api.example.test");

      await expect(
        client.createIssue({ title: "Created", properties: { "property-1": "value" } }),
      ).rejects.toThrow("does not support atomic custom properties");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.example.test/api/config");
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    });

    it("preflights properties and requires the canonical response snapshot", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ issue_create_properties_supported: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              ...validIssue,
              properties: { "property-1": ["first", "second"] },
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          ),
        );
      vi.stubGlobal("fetch", fetchMock);
      const client = new ApiClient("https://api.example.test");

      await expect(
        client.createIssue({
          title: "Created",
          properties: { "property-1": ["second", "first", "second"] },
        }),
      ).resolves.toMatchObject({ properties: { "property-1": ["first", "second"] } });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
    });

    it("reports a created identifier when the response property snapshot mismatches", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ issue_create_properties_supported: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(validIssue), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const client = new ApiClient("https://api.example.test");

      await expect(
        client.createIssue({ title: "Created", properties: { "property-1": "value" } }),
      ).rejects.toThrow("Issue MUL-1 was created");
    });
  });

  describe("comment source-context sub-issues", () => {
    it("preflights manual sub-issue properties and validates their snapshot", async () => {
      const issue = {
        id: "issue-2",
        workspace_id: "ws-1",
        number: 2,
        identifier: "MUL-2",
        title: "Child",
        description: null,
        status: "todo",
        priority: "none",
        assignee_type: null,
        assignee_id: null,
        creator_type: "member",
        creator_id: "user-1",
        parent_issue_id: "issue-1",
        project_id: null,
        position: 0,
        stage: null,
        start_date: null,
        due_date: null,
        metadata: {},
        properties: { "property-1": true },
        created_at: "2025-01-01T00:00:00Z",
        updated_at: "2025-01-01T00:00:00Z",
      };
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ issue_create_properties_supported: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(issue), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const client = new ApiClient("https://api.example.test");

      await expect(
        client.createCommentSubIssue("comment-1", {
          mode: "manual",
          capture_token: "token",
          issue: { title: "Child", properties: { "property-1": true } },
        }),
      ).resolves.toMatchObject({ id: "issue-2" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[0]).toBe(
        "https://api.example.test/api/comments/comment-1/sub-issues",
      );
    });

    it("uses the dedicated endpoint for agent creation", async () => {
      stubFetchJson({ task_id: "task-1" }, 202);
      const client = new ApiClient("https://api.example.test");
      await expect(client.createCommentSubIssue("comment-1", {
        mode: "agent",
        capture_token: "sha256:digest:issue",
        quick_create: { agent_id: "agent-1", prompt: "new work" },
      })).resolves.toEqual({ task_id: "task-1" });
      expect(fetch).toHaveBeenCalledWith(
        "https://api.example.test/api/comments/comment-1/sub-issues",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it.each([404, 405])("maps server status %s to source_context_server_unsupported", async (status) => {
      stubFetchJson({ error: "not found" }, status);
      const client = new ApiClient("https://api.example.test");
      await expect(client.createCommentSubIssue("comment-1", {
        mode: "agent",
        capture_token: "token",
        quick_create: { agent_id: "agent-1", prompt: "new work" },
      })).rejects.toMatchObject({ body: { code: "source_context_server_unsupported" } });
    });

    it("rejects a malformed source-context retry response", async () => {
      stubFetchJson({ id: 42 }, 202);
      const client = new ApiClient("https://api.example.test");
      await expect(client.retrySourceContextQuickCreate("task-1")).rejects.toThrow(
        "Invalid source-context retry response",
      );
    });
  });

  describe("searchIssues", () => {
    it("falls back to an empty result when the response is malformed", async () => {
      stubFetchJson({ issues: "not-an-array", total: 0 });
      const client = new ApiClient("https://api.example.test");
      const res = await client.searchIssues({ q: "bug" });
      expect(res).toEqual({ issues: [] });
    });

    it("accepts a response without an exact total", async () => {
      stubFetchJson({ issues: [] });
      const client = new ApiClient("https://api.example.test");
      const res = await client.searchIssues({ q: "bug" });
      expect(res).toEqual({ issues: [] });
    });
  });

  describe("searchProjects", () => {
    it("falls back to an empty result when the response is malformed", async () => {
      stubFetchJson({ projects: "not-an-array", total: 0 });
      const client = new ApiClient("https://api.example.test");
      const res = await client.searchProjects({ q: "roadmap" });
      expect(res).toEqual({ projects: [] });
    });

    it("accepts a response without an exact total", async () => {
      stubFetchJson({ projects: [] });
      const client = new ApiClient("https://api.example.test");
      const res = await client.searchProjects({ q: "roadmap" });
      expect(res).toEqual({ projects: [] });
    });
  });

  // Local search index sync applies whatever these return to the local copy,
  // so a malformed body rejects instead of degrading to an empty page.
  describe("search index sync", () => {
    it("sends the workspace slug and parses a snapshot page", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            issues: [],
            comments: [{ id: "c1", issue_id: "i1", content: "hi", created_at: "2026-01-01T00:00:00.5Z" }],
            projects: [],
            next_after_number: 200,
            done: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const client = new ApiClient("https://api.example.test");

      const page = await client.getSearchIndexSnapshot({ workspaceSlug: "acme", afterNumber: 0, limit: 200 });

      expect(page.comments).toHaveLength(1);
      expect(page.done).toBe(false);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(String(url)).toBe("https://api.example.test/api/search-index/snapshot?after_number=0&limit=200");
      expect((init as RequestInit).headers).toMatchObject({ "X-Workspace-Slug": "acme" });
    });

    it("rejects malformed manifest, snapshot, and changes bodies", async () => {
      const client = new ApiClient("https://api.example.test");

      stubFetchJson({ cursor: "", issue_count: 0, comment_count: 0, project_count: 0, text_bytes: 0 });
      await expect(client.getSearchIndexManifest({ workspaceSlug: "acme" })).rejects.toThrow(/Malformed response/);

      stubFetchJson({ issues: "nope", comments: [], projects: [], next_after_number: 0, done: true });
      await expect(client.getSearchIndexSnapshot({ workspaceSlug: "acme", afterNumber: 0 })).rejects.toThrow(
        /Malformed response/,
      );

      stubFetchJson({ issues: [], comments: [], projects: [], cursor: "c2", has_more: false });
      await expect(client.getSearchIndexChanges({ workspaceSlug: "acme", cursor: "c1" })).rejects.toThrow(
        /Malformed response/,
      );
    });

    it("surfaces an expired cursor as a 410 ApiError", async () => {
      stubFetchJson({ error: "search index cursor expired; rebuild the local index" }, 410);
      const client = new ApiClient("https://api.example.test");
      const err = await client.getSearchIndexChanges({ workspaceSlug: "acme", cursor: "c1" }).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(410);
    });
  });

  describe("listAutopilots", () => {
    const baseAutopilot = {
      id: "ap-1",
      workspace_id: "ws-1",
      title: "Daily triage",
      description: null,
      assignee_id: "agent-1",
      status: "active",
      execution_mode: "run_only",
      issue_title_template: null,
      created_by_type: "member",
      created_by_id: "user-1",
      last_run_at: null,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T00:00:00Z",
    };

    it("falls back to an empty list when the response is malformed", async () => {
      stubFetchJson({ autopilots: "not-an-array", total: 1 });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listAutopilots();
      expect(res).toEqual({ autopilots: [], total: 0 });
    });

    it("accepts an old-server row without assignee_type or derived fields", async () => {
      // Pre-MUL-2429 servers omit assignee_type; servers older than the
      // list-derived-fields change omit trigger_kinds/next_run_at/
      // last_run_status. Both must parse, not fall back.
      stubFetchJson({ autopilots: [baseAutopilot], total: 1 });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listAutopilots();
      expect(res.autopilots).toHaveLength(1);
      expect(res.autopilots[0]?.assignee_type).toBe("agent");
      expect(res.autopilots[0]?.trigger_kinds).toBeUndefined();
      expect(res.autopilots[0]?.last_run_status).toBeUndefined();
    });

    it("passes derived fields through and tolerates enum drift", async () => {
      stubFetchJson({
        autopilots: [
          {
            ...baseAutopilot,
            assignee_type: "squad",
            trigger_kinds: ["schedule", "some_future_kind"],
            next_run_at: "2026-06-13T09:00:00Z",
            last_run_status: "some_future_status",
          },
        ],
        total: 1,
      });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listAutopilots();
      expect(res.autopilots[0]?.trigger_kinds).toEqual([
        "schedule",
        "some_future_kind",
      ]);
      expect(res.autopilots[0]?.next_run_at).toBe("2026-06-13T09:00:00Z");
      expect(res.autopilots[0]?.last_run_status).toBe("some_future_status");
    });
  });

  describe("getConfig", () => {
    it("preserves an omitted daemon setup target for legacy self-host detection", async () => {
      stubFetchJson({
        daemon_server_url: "https://api.example.com",
        daemon_app_url: "https://app.example.com",
      });
      const config = await new ApiClient("https://api.example.test").getConfig();
      expect(config.daemon_setup_target).toBeUndefined();
      expect(config.daemon_server_url).toBe("https://api.example.com");
      expect(config.daemon_app_url).toBe("https://app.example.com");
    });

    it.each([null, 123, {}, "unexpected", "unknown"])(
      "does not infer Cloud from an unrecognized daemon setup target: %j",
      async (target) => {
        stubFetchJson({
          daemon_setup_target: target,
          daemon_server_url: "https://api.example.com",
          daemon_app_url: "https://app.example.com",
        });
        const config = await new ApiClient("https://api.example.test").getConfig();
        expect(config.daemon_setup_target).toBe("unknown");
      },
    );

    it.each(["cloud", "self_host"])("preserves the confirmed daemon setup target %s", async (target) => {
      stubFetchJson({ cdn_domain: "", daemon_setup_target: target });
      const config = await new ApiClient("https://api.example.test").getConfig();
      expect(config.daemon_setup_target).toBe(target);
    });

    it("drops malformed daemon setup URLs instead of throwing", async () => {
      stubFetchJson({
        cdn_domain: "cdn.example.com",
        daemon_server_url: { wrong: "shape" },
        daemon_app_url: 123,
        feature_flags: { connected_apps: true },
      });
      const client = new ApiClient("https://api.example.test");
      const config = await client.getConfig();
      expect(config.cdn_domain).toBe("cdn.example.com");
      expect(config.daemon_server_url).toBeUndefined();
      expect(config.daemon_app_url).toBeUndefined();
      expect(config.feature_flags?.connected_apps).toBe(true);
    });
  });

  describe("listComments", () => {
    it("returns [] when the response is not an array", async () => {
      stubFetchJson({ wrong: "shape" });
      const client = new ApiClient("https://api.example.test");
      const comments = await client.listComments("issue-1");
      expect(comments).toEqual([]);
    });
  });

  describe("previewCommentTriggers", () => {
    it("returns an empty agent list when the response is malformed", async () => {
      stubFetchJson({ agents: "not-an-array" });
      const client = new ApiClient("https://api.example.test");
      const preview = await client.previewCommentTriggers("issue-1", "hello");
      expect(preview).toEqual({ agents: [] });
    });
  });

  describe("listIssueSubscribers", () => {
    it("returns [] when the response is null", async () => {
      stubFetchJson(null);
      const client = new ApiClient("https://api.example.test");
      const subs = await client.listIssueSubscribers("issue-1");
      expect(subs).toEqual([]);
    });

    const subscriber = (delivery?: unknown) => ({
      issue_id: "issue-1",
      user_type: "member",
      user_id: "user-1",
      reason: "commenter",
      created_at: "2026-01-01T00:00:00Z",
      ...(delivery === undefined ? {} : { delivery }),
    });

    it("keeps each valid delivery tier", async () => {
      stubFetchJson(["all", "key_updates", "delegated"].map(subscriber));
      const client = new ApiClient("https://api.example.test");
      const subs = await client.listIssueSubscribers("issue-1");
      expect(subs.map((s) => s.delivery)).toEqual(["all", "key_updates", "delegated"]);
    });

    it.each([
      { name: "missing", delivery: undefined },
      { name: "unknown", delivery: "muted" },
      { name: "malformed", delivery: 42 },
      { name: "null", delivery: null },
    ])("keeps the row without a tier when delivery is $name", async ({ delivery }) => {
      stubFetchJson([subscriber(delivery)]);
      const client = new ApiClient("https://api.example.test");
      const subs = await client.listIssueSubscribers("issue-1");
      expect(subs).toHaveLength(1);
      expect(subs[0]).toMatchObject({ user_id: "user-1", reason: "commenter" });
      expect(subs[0]!.delivery).toBeUndefined();
    });
  });

  describe("listChildIssues", () => {
    it("returns { issues: [] } when the issues field is missing", async () => {
      stubFetchJson({});
      const client = new ApiClient("https://api.example.test");
      const res = await client.listChildIssues("issue-1");
      expect(res).toEqual({ issues: [] });
    });
  });

  describe("listIssueDuplicates", () => {
    it("falls back to an empty relation when the body is null", async () => {
      stubFetchJson(null);
      const client = new ApiClient("https://api.example.test");
      const res = await client.listIssueDuplicates("issue-1");
      expect(res).toEqual({ duplicate_of: null, duplicates: [] });
    });

    it("defaults missing fields instead of failing", async () => {
      stubFetchJson({});
      const client = new ApiClient("https://api.example.test");
      const res = await client.listIssueDuplicates("issue-1");
      expect(res).toEqual({ duplicate_of: null, duplicates: [] });
    });
  });

  describe("getChildIssueProgress", () => {
    it("validates the response before query selectors iterate it", async () => {
      stubFetchJson({ progress: "invalid" });
      const client = new ApiClient("https://api.example.test");

      await expect(client.getChildIssueProgress()).resolves.toEqual({
        progress: [],
      });
    });
  });

  describe("listIssuePullRequestSummaries", () => {
    it("drops a malformed row instead of blanking every card's PR chips", async () => {
      stubFetchJson({
        pull_requests: [
          {
            issue_id: "issue-1",
            id: "pr-1",
            repo_owner: "acme",
            repo_name: "widget",
            number: 1,
            state: "merged",
            html_url: "https://github.com/acme/widget/pull/1",
          },
          { issue_id: "issue-1", id: "pr-2", number: "two" },
        ],
      });
      const client = new ApiClient("https://api.example.test");

      await expect(client.listIssuePullRequestSummaries()).resolves.toEqual({
        pull_requests: [
          {
            issue_id: "issue-1",
            id: "pr-1",
            provider: "github",
            repo_owner: "acme",
            repo_name: "widget",
            number: 1,
            title: "",
            state: "merged",
            html_url: "https://github.com/acme/widget/pull/1",
          },
        ],
      });
    });

    it("falls back to no PRs when the list is not an array", async () => {
      stubFetchJson({ pull_requests: "invalid" });
      const client = new ApiClient("https://api.example.test");

      await expect(client.listIssuePullRequestSummaries()).resolves.toEqual({
        pull_requests: [],
      });
    });
  });

  describe("listAutopilotDeliveries", () => {
    it("falls back to an empty list when the body is null", async () => {
      stubFetchJson(null);
      const client = new ApiClient("https://api.example.test");
      const res = await client.listAutopilotDeliveries("ap-1");
      expect(res).toEqual({ deliveries: [], total: 0 });
    });

    it("falls back to an empty list when `deliveries` is not an array", async () => {
      stubFetchJson({ deliveries: "not-an-array", total: 0 });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listAutopilotDeliveries("ap-1");
      expect(res).toEqual({ deliveries: [], total: 0 });
    });

    it("accepts an unknown future status value rather than dropping the row", async () => {
      // Server-side enum drift (e.g. new `quarantined` state). The list
      // must still surface the row; downstream UI code's `default` arm
      // handles unknown values with a generic visual.
      stubFetchJson({
        deliveries: [
          {
            id: "d-1",
            workspace_id: "ws-1",
            autopilot_id: "ap-1",
            trigger_id: "t-1",
            provider: "github",
            event: "pull_request.opened",
            dedupe_key: "abc",
            dedupe_source: "x-github-delivery",
            signature_status: "valid",
            status: "quarantined",
            attempt_count: 1,
            content_type: "application/json",
            response_status: 200,
            autopilot_run_id: null,
            replayed_from_delivery_id: null,
            error: null,
            received_at: "2026-01-01T00:00:00Z",
            last_attempt_at: "2026-01-01T00:00:00Z",
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        total: 1,
      });
      const client = new ApiClient("https://api.example.test");
      const res = await client.listAutopilotDeliveries("ap-1");
      expect(res.deliveries).toHaveLength(1);
      expect(res.deliveries[0]?.status).toBe("quarantined");
      expect(res.deliveries[0]?.dispatch_attempts).toBe(0);
      expect(res.deliveries[0]?.available_at).toBe("");
    });
  });

  describe("getAutopilotDelivery", () => {
    it("falls back to a placeholder carrying the requested id", async () => {
      stubFetchJson({ wrong: "shape" });
      const client = new ApiClient("https://api.example.test");
      const detail = await client.getAutopilotDelivery("ap-1", "d-1");
      expect(detail.id).toBe("d-1");
      expect(detail.autopilot_id).toBe("ap-1");
    });
  });

  describe("listAgentBuilderSessions", () => {
    it("falls back to no drafts when the response is malformed", async () => {
      stubFetchJson({ unexpected: "shape" });
      const client = new ApiClient("https://api.example.test");
      expect(await client.listAgentBuilderSessions()).toEqual([]);
    });

    // Losing the whole row would lose the conversation. A draft missing its
    // runtime degrades to "let the user pick one" instead.
    it("keeps a draft whose runtime the server omitted", async () => {
      stubFetchJson({
        sessions: [{ session_id: "s-1", title: "Create an agent" }],
      });
      const client = new ApiClient("https://api.example.test");
      const sessions = await client.listAgentBuilderSessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.session_id).toBe("s-1");
      expect(sessions[0]?.runtime_id).toBe("");
    });

    // An installed desktop build can outrun a self-hosted backend. Without this
    // the Agents page would error instead of simply offering no drafts.
    it("treats a 404 from an older backend as no drafts", async () => {
      stubFetchJson({ error: "not found" }, 404);
      const client = new ApiClient("https://api.example.test");
      expect(await client.listAgentBuilderSessions()).toEqual([]);
    });
  });

  describe("cronPreview", () => {
    it("returns the parsed next runs", async () => {
      stubFetchJson({
        next_runs: ["2026-07-14T01:00:00Z", "2026-07-14T03:00:00Z"],
      });
      const client = new ApiClient("https://api.example.test");
      const res = await client.cronPreview({
        expr: "0 9-21/2 * * *",
        tz: "Asia/Shanghai",
      });
      expect(res).toEqual({
        next_runs: ["2026-07-14T01:00:00Z", "2026-07-14T03:00:00Z"],
      });
    });

    it("URL-encodes the expression and timezone", async () => {
      stubFetchJson({ next_runs: [] });
      const client = new ApiClient("https://api.example.test");
      await client.cronPreview({ expr: "0 9-21/2 * * 2-4", tz: "Asia/Shanghai" });
      const url = String(vi.mocked(fetch).mock.calls[0]?.[0]);
      expect(url).toContain("/api/autopilots/cron-preview?");
      expect(url).toContain("expr=0+9-21%2F2+*+*+2-4");
      expect(url).toContain("tz=Asia%2FShanghai");
    });

    it("returns an empty list verbatim when the expression never fires", async () => {
      stubFetchJson({ next_runs: [] });
      const client = new ApiClient("https://api.example.test");
      const res = await client.cronPreview({ expr: "0 0 30 2 *", tz: "UTC" });
      expect(res).toEqual({ next_runs: [] });
    });

    it("falls back to null when the response is malformed", async () => {
      // null, not [] — the caller must be able to tell "unreadable response"
      // apart from "this expression never fires".
      stubFetchJson({ next_runs: "not-an-array" });
      const client = new ApiClient("https://api.example.test");
      const res = await client.cronPreview({ expr: "0 9 * * *", tz: "UTC" });
      expect(res).toEqual({ next_runs: null });
    });

    it("falls back to null when the field is missing entirely", async () => {
      stubFetchJson({ runs: ["2026-07-14T01:00:00Z"] });
      const client = new ApiClient("https://api.example.test");
      const res = await client.cronPreview({ expr: "0 9 * * *", tz: "UTC" });
      expect(res).toEqual({ next_runs: null });
    });
  });

});

// Direct tests for the helper, decoupled from any specific endpoint —
// guards against an endpoint refactor masking a regression in the helper.
describe("parseWithFallback", () => {
  const opts = { endpoint: "TEST /unit" };

  it("returns parsed data on success", () => {
    const schema = z.object({ id: z.string() });
    const out = parseWithFallback({ id: "x" }, schema, { id: "fallback" }, opts);
    expect(out).toEqual({ id: "x" });
  });

  it("returns the fallback when validation fails", () => {
    const schema = z.object({ id: z.string() });
    const fallback = { id: "fallback" };
    const out = parseWithFallback({ id: 123 }, schema, fallback, opts);
    expect(out).toBe(fallback);
  });

  it("returns the fallback when data is null", () => {
    const schema = z.object({ id: z.string() });
    const fallback = { id: "fallback" };
    const out = parseWithFallback(null, schema, fallback, opts);
    expect(out).toBe(fallback);
  });
});

describe("dashboard request interval", () => {
  it("forwards the full weekly interval to each dashboard endpoint", async () => {
    const client = new ApiClient("https://api.example.test");
    const calls = [
      client.getDashboardUsageDaily.bind(client),
      client.getDashboardUsageByAgent.bind(client),
      client.getDashboardAgentRunTime.bind(client),
      client.getDashboardRunTimeDaily.bind(client),
      client.getDashboardFailuresDaily.bind(client),
      client.getDashboardFailuresByAgent.bind(client),
    ];
    for (const call of calls) {
      const fetchMock = vi.fn(async (_url: RequestInfo | URL) =>
        new Response("[]", { headers: { "Content-Type": "application/json" } }),
      );
      vi.stubGlobal("fetch", fetchMock);
      expect(await call({ days: 371, tz: "UTC" })).toEqual([]);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain("days=371");
    }
  });
});
