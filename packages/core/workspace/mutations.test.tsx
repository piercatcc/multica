/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import type { WorkspaceMcpServer } from "../types";
import { useUpdateWorkspaceMcpServer } from "./mutations";
import { agentMcpServersOptions, workspaceKeys } from "./queries";

function createWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("useUpdateWorkspaceMcpServer", () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
  });

  afterEach(() => {
    qc.clear();
    vi.restoreAllMocks();
  });

  it.each([
    {
      change: "renaming a server",
      update: { name: "renamed" },
      expected: { name: "renamed", transport: "http" },
    },
    {
      change: "replacing HTTP configuration with stdio",
      update: { config: { command: "mcp-server", args: [] } },
      expected: { name: "original", transport: "stdio" },
    },
  ])("refreshes active and invalidates inactive agent assignments after $change", async ({ update, expected }) => {
    const original: WorkspaceMcpServer = {
      id: "server-1",
      workspace_id: "ws-1",
      name: "original",
      transport: "http",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    let current = original;
    const updateWorkspaceMcpServer = vi.fn<ApiClient["updateWorkspaceMcpServer"]>()
      .mockImplementation(async () => {
        current = { ...original, ...expected };
        return current;
      });
    const listAgentMcpServers = vi.fn<ApiClient["listAgentMcpServers"]>()
      .mockImplementation(async () => [{ ...current, enabled: true }]);
    setApiInstance({ updateWorkspaceMcpServer, listAgentMcpServers } as unknown as ApiClient);

    const activeKey = agentMcpServersOptions("agent-1").queryKey;
    const inactiveKey = agentMcpServersOptions("agent-2").queryKey;
    qc.setQueryData(workspaceKeys.mcpServers("ws-1"), [original]);
    qc.setQueryData(activeKey, [{ ...original, enabled: true }]);
    qc.setQueryData(inactiveKey, [{ ...original, enabled: false }]);

    const { result } = renderHook(() => ({
      assignment: useQuery(agentMcpServersOptions("agent-1")),
      updateServer: useUpdateWorkspaceMcpServer("ws-1"),
    }), { wrapper: createWrapper(qc) });

    // Infinity staleTime reproduces a previously visited agent page whose
    // assignment otherwise never refreshes when the workspace library changes.
    expect(result.current.assignment.data).toEqual([{ ...original, enabled: true }]);
    expect(listAgentMcpServers).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.updateServer.mutateAsync({ serverId: "server-1", ...update });
    });

    expect(updateWorkspaceMcpServer).toHaveBeenCalledWith("ws-1", "server-1", update);
    expect(qc.getQueryState(workspaceKeys.mcpServers("ws-1"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(inactiveKey)?.isInvalidated).toBe(true);
    await waitFor(() => {
      expect(result.current.assignment.data).toEqual([{ ...original, ...expected, enabled: true }]);
    });
    expect(listAgentMcpServers).toHaveBeenCalledWith("agent-1");
  });

  it("refetches authoritative assignments while preserving a failed update's rejection", async () => {
    const original: WorkspaceMcpServer = {
      id: "server-1",
      workspace_id: "ws-1",
      name: "original",
      transport: "http",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const responseLost = new Error("response lost after update committed");
    const authoritative = [{ ...original, name: "renamed", enabled: false }];
    const updateWorkspaceMcpServer = vi.fn<ApiClient["updateWorkspaceMcpServer"]>()
      .mockRejectedValue(responseLost);
    const listAgentMcpServers = vi.fn<ApiClient["listAgentMcpServers"]>()
      .mockResolvedValue(authoritative);
    setApiInstance({ updateWorkspaceMcpServer, listAgentMcpServers } as unknown as ApiClient);

    qc.setQueryData(workspaceKeys.mcpServers("ws-1"), [original]);
    qc.setQueryData(agentMcpServersOptions("agent-1").queryKey, [
      { ...original, enabled: true },
    ]);
    const { result } = renderHook(() => ({
      assignment: useQuery(agentMcpServersOptions("agent-1")),
      updateServer: useUpdateWorkspaceMcpServer("ws-1"),
    }), { wrapper: createWrapper(qc) });

    expect(listAgentMcpServers).not.toHaveBeenCalled();
    await act(async () => {
      await expect(result.current.updateServer.mutateAsync({
        serverId: "server-1",
        name: "renamed",
      })).rejects.toBe(responseLost);
    });

    expect(qc.getQueryState(workspaceKeys.mcpServers("ws-1"))?.isInvalidated).toBe(true);
    await waitFor(() => {
      expect(result.current.assignment.data).toEqual(authoritative);
      expect(result.current.updateServer.error).toBe(responseLost);
    });
    expect(listAgentMcpServers).toHaveBeenCalledWith("agent-1");
  });
});
