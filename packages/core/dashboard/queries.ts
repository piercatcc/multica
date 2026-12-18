import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "../api";
import type { DashboardRequestParams } from "../api/client";

type DashboardKeyPart =
  | "daily"
  | "by-agent"
  | "by-squad"
  | "agent-runtime"
  | "squad-runtime"
  | "runtime-daily"
  | "failures-daily"
  | "failures-by-agent"
  | "failures-by-squad";

const dashboardKey = (
  wsId: string,
  part: DashboardKeyPart,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) =>
  squadId === null
    ? (["dashboard", wsId, part, days, projectId, tz] as const)
    : (["dashboard", wsId, part, days, projectId, tz, squadId] as const);

export const dashboardKeys = {
  all: (wsId: string) => ["dashboard", wsId] as const,
  daily: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "daily", days, projectId, tz, squadId),
  byAgent: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "by-agent", days, projectId, tz, squadId),
  bySquad: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "by-squad", days, projectId, tz, squadId),
  agentRuntime: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "agent-runtime", days, projectId, tz, squadId),
  squadRuntime: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "squad-runtime", days, projectId, tz, squadId),
  runTimeDaily: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "runtime-daily", days, projectId, tz, squadId),
  failuresDaily: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "failures-daily", days, projectId, tz, squadId),
  failuresByAgent: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "failures-by-agent", days, projectId, tz, squadId),
  failuresBySquad: (
    wsId: string,
    days: number,
    projectId: string | null,
    tz: string,
    squadId: string | null = null,
  ) => dashboardKey(wsId, "failures-by-squad", days, projectId, tz, squadId),
};

// The server materializes these rollups on a 5-minute cadence, so a mounted
// dashboard re-polls on that same cadence — polling faster would only re-read
// an unchanged rollup. The short staleTime keeps re-entering the page honest:
// anything older than a minute refetches on mount instead of waiting out the
// interval. Neither fires for unmounted queries or backgrounded windows.
const STALE_TIME = 60 * 1000;
const REFETCH_INTERVAL = 5 * 60 * 1000;

// Range changes should keep the previous result mounted so KPI cards and
// charts transition in place instead of falling back to a full-page skeleton.
// Scope changes are deliberately excluded: carrying data across workspaces,
// projects, report kinds or timezones would briefly show the wrong rows.
function isSameDashboardScope(
  previousKey: readonly unknown[] | undefined,
  nextKey: readonly unknown[],
): boolean {
  if (!previousKey || previousKey.length !== nextKey.length) return false;
  return previousKey.every(
    (part, index) => index === 3 || Object.is(part, nextKey[index]),
  );
}

type DashboardFetcher<T> = (params: DashboardRequestParams) => Promise<T[]>;

// `tz` participates in every dashboard key so a Preferences change
// repoints the cache. Every series — token rollups and the
// atq.completed_at-based run-time / failure series — slices its day boundary
// in the viewer's tz, so all the dashboard tabs always agree.
function dashboardOptions<T>(
  part: DashboardKeyPart,
  fetcher: DashboardFetcher<T>,
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  const queryKey = dashboardKey(wsId, part, days, projectId, tz, squadId);
  return queryOptions({
    queryKey,
    queryFn: () => fetcher({
      days,
      project_id: projectId ?? undefined,
      squad_id: squadId ?? undefined,
      tz,
    }),
    enabled: !!wsId,
    staleTime: STALE_TIME,
    refetchInterval: REFETCH_INTERVAL,
    placeholderData: (previousData: T[] | undefined, previousQuery) =>
      isSameDashboardScope(previousQuery?.queryKey, queryKey)
        ? keepPreviousData(previousData)
        : undefined,
  });
}

export function dashboardUsageDailyOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "daily",
    (params) => api.getDashboardUsageDaily(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardUsageByAgentOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "by-agent",
    (params) => api.getDashboardUsageByAgent(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardUsageBySquadOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "by-squad",
    (params) => api.getDashboardUsageBySquad(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardAgentRunTimeOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "agent-runtime",
    (params) => api.getDashboardAgentRunTime(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardSquadRunTimeOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "squad-runtime",
    (params) => api.getDashboardSquadRunTime(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardRunTimeDailyOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "runtime-daily",
    (params) => api.getDashboardRunTimeDaily(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardFailuresDailyOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "failures-daily",
    (params) => api.getDashboardFailuresDaily(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardFailuresByAgentOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "failures-by-agent",
    (params) => api.getDashboardFailuresByAgent(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}

export function dashboardFailuresBySquadOptions(
  wsId: string,
  days: number,
  projectId: string | null,
  tz: string,
  squadId: string | null = null,
) {
  return dashboardOptions(
    "failures-by-squad",
    (params) => api.getDashboardFailuresBySquad(params),
    wsId,
    days,
    projectId,
    tz,
    squadId,
  );
}
