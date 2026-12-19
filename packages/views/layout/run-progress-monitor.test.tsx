import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useContext, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { toast } from "sonner";
import { renderWithI18n } from "../test/i18n";
import { quietLevel, RunProgressContext } from "../common/run-progress";
import { RunProgressMonitor } from "./run-progress-monitor";

const fetchSnapshot = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@multica/core/agents/queries", () => ({
  agentTaskSnapshotOptions: (ws: string) => ({ queryKey: [ws], queryFn: fetchSnapshot }),
}));
vi.mock("@multica/core/workspace/hooks", () => ({ useActorName: () => ({ getActorName: () => "Worker" }) }));
vi.mock("../common/task-transcript", () => ({ TranscriptButton: ({ headerSlot }: { headerSlot: ReactNode }) => <>{headerSlot}</> }));
vi.mock("@multica/core/issues/mutations", () => ({ useCancelIssueRun: () => ({}) }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({}) }));
vi.mock("../navigation", () => ({ useNavigation: () => ({}) }));
vi.mock("../issues/components/terminate-task-confirm-dialog", () => ({ TerminateTaskConfirmDialog: () => null }));

it("uses inclusive two, five and ten minute boundaries", () => {
  expect([0, 1, 2, 4, 5, 9, 10, 60].map(quietLevel)).toEqual([
    null, null, "waiting", "waiting", "stalled", "stalled", "prolonged", "prolonged",
  ]);
});

function Inspector() {
  const { runs, inspect } = useContext(RunProgressContext);
  return <button onClick={() => inspect("run")}>{runs[0]?.level ?? "clear"}</button>;
}

it("notifies once per stage, respects keep waiting, and rearms after progress", async () => {
  const client = new QueryClient();
  const task = (minutes: number, seq = 1, status = "running") => ({
    id: "run", status, agent_id: "worker",
    progress: { at: new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString(), event: "tool_use", seq, quiet_minutes: minutes },
  });
  fetchSnapshot.mockResolvedValue([task(2)]);
  const set = (minutes: number, seq = 1, status = "running") => act(async () => {
    client.setQueryData(["ws"], [task(minutes, seq, status)]);
  });
  const view = renderWithI18n(
    <QueryClientProvider client={client}>
      <RunProgressMonitor wsId="ws"><Inspector /></RunProgressMonitor>
    </QueryClientProvider>,
  );
  await screen.findByText("waiting");
  expect(toast.warning).not.toHaveBeenCalled();
  await set(5);
  await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
  await set(6);
  fireEvent.click(await screen.findByText("stalled"));
  fireEvent.click(await screen.findByText("Keep waiting"));
  await set(10);
  await screen.findByText("prolonged");
  expect(toast.warning).toHaveBeenCalledTimes(1);
  await set(0, 2);
  await screen.findByText("clear");
  await set(5, 2);
  await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(2));
  await set(10, 2);
  await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(3));
  await set(12, 2, "completed");
  await screen.findByText("clear");
  expect(toast.dismiss).toHaveBeenCalled();
  view.unmount();
  client.clear();
});
