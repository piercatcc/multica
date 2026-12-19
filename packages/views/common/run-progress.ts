import { createContext, useContext } from "react";
import type { AgentTask } from "@multica/core/types";
import { useT } from "../i18n";

export function quietLevel(minutes: number) {
  if (minutes >= 10) return "prolonged";
  if (minutes >= 5) return "stalled";
  if (minutes >= 2) return "waiting";
  return null;
}

export function quietRun(task: AgentTask) {
  const progress = task.progress;
  if (task.status !== "running" || !progress) return null;
  const level = quietLevel(progress.quiet_minutes);
  if (!level) return null;
  return {
    task, progress, level,
    // Retiming the same event must not override a decision to keep waiting.
    episode: [task.id, task.started_at, progress.seq].join("/"),
  };
}

export type QuietRun = NonNullable<ReturnType<typeof quietRun>>;

export const RunProgressContext = createContext<{
  runs: QuietRun[];
  inspect: (id: string) => void;
}>({ runs: [], inspect: () => {} });

export function useQuietRun(issueId: string) {
  return useContext(RunProgressContext).runs.find((run) => run.task.issue_id === issueId);
}

export function useTaskQuietRun(task: AgentTask) {
  const { runs } = useContext(RunProgressContext);
  return task.status === "running" ? runs.find((run) => run.task.id === task.id) : undefined;
}

export function useRunProgressText() {
  const { t } = useT("issues");
  return (run: QuietRun) => {
    const { level, progress } = run;
    const label = level === "prolonged" ? t(($) => $.run_progress.prolonged)
      : level === "stalled" ? t(($) => $.run_progress.stalled)
      : t(($) => $.run_progress.waiting);
    const quiet = t(($) => $.run_progress.quiet, { minutes: progress.quiet_minutes });
    return { label, quiet, summary: label + " · " + quiet };
  };
}
