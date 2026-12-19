"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { agentTaskSnapshotOptions } from "@multica/core/agents/queries";
import { useCancelIssueRun } from "@multica/core/issues/mutations";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { Button } from "@multica/ui/components/ui/button";
import { quietRun, RunProgressContext, useRunProgressText, type QuietRun } from "../common/run-progress";
import { TranscriptButton } from "../common/task-transcript";
import { useT } from "../i18n";
import { TerminateTaskConfirmDialog } from "../issues/components/terminate-task-confirm-dialog";
import { useNavigation } from "../navigation";

export function RunProgressMonitor({ wsId, children }: { wsId: string; children: ReactNode }) {
  const { t } = useT("issues");
  const { getActorName } = useActorName();
  const text = useRunProgressText();
  const [selected, setSelected] = useState<string | null>(null);
  const { data, isError, isFetchedAfterMount } = useQuery({
    ...agentTaskSnapshotOptions(wsId),
    refetchOnMount: "always",
    refetchInterval: (query) => query.state.data?.some((task) => task.status === "running") ? 30_000 : false,
    refetchIntervalInBackground: true,
  });
  const runs = useMemo(() => {
    if (!isFetchedAfterMount || isError) return [];
    return (data ?? []).map(quietRun).filter((run) => run !== null)
      .sort((a, b) => b.progress.quiet_minutes - a.progress.quiet_minutes);
  }, [data, isError, isFetchedAfterMount]);
  const inspect = useCallback((id: string) => setSelected(id), []);
  const value = useMemo(() => ({ runs, inspect }), [runs, inspect]);
  const notified = useRef(new Map<string, string>());
  const current = runs.find((run) => run.task.id === selected);
  const inspected = selected ? data?.find((task) => task.id === selected && task.status === "running" && task.progress) : null;

  useEffect(() => {
    if (isError) return;
    const seen = notified.current;
    const active = new Set(runs.map((run) => run.episode));
    for (const key of seen.keys()) {
      if (!active.has(key)) {
        toast.dismiss(key);
        seen.delete(key);
      }
    }
    for (const run of runs) {
      const { task, level, episode } = run;
      if (level === "waiting" || seen.get(episode) === level || seen.get(episode) === "muted") continue;
      seen.set(episode, level);
      const name = [task.issue_identifier, task.issue_title, getActorName("agent", task.agent_id)].filter(Boolean).join(" · ");
      toast.warning(text(run).summary, {
        id: episode, description: name, duration: 15_000,
        action: { label: t(($) => $.run_progress.view), onClick: () => inspect(task.id) },
      });
    }
  }, [runs, isError, getActorName, inspect, text, t]);
  useEffect(() => {
    const seen = notified.current;
    return () => {
      for (const key of seen.keys()) toast.dismiss(key);
      seen.clear();
    };
  }, []);
  useEffect(() => {
    if (selected && !inspected) setSelected(null);
  }, [selected, inspected]);

  return (
    <RunProgressContext.Provider value={value}>
      {children}
      {inspected && (
        <TranscriptButton
          key={inspected.id}
          task={inspected}
          agentName={getActorName("agent", inspected.agent_id)}
          renderButton={false}
          open
          isLive
          onOpenChange={(open) => { if (!open) setSelected(null); }}
          headerSlot={current && (
            <ProgressActions key={current.episode} wsId={wsId} run={current} close={() => setSelected(null)} wait={() => {
              notified.current.set(current.episode, "muted");
              toast.dismiss(current.episode);
              setSelected(null);
            }} />
          )}
        />
      )}
    </RunProgressContext.Provider>
  );
}

function ProgressActions({ wsId, run, close, wait }: {
  wsId: string;
  run: QuietRun;
  close: () => void;
  wait: () => void;
}) {
  const { t } = useT("issues");
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const { task, progress } = run;
  const progressText = useRunProgressText();
  const { summary } = progressText(run);
  const [confirm, setConfirm] = useState(false);
  const cancel = useCancelIssueRun(task.issue_id);
  const client = useQueryClient();
  const href = task.issue_id
    ? paths.issueDetail(issueRouteRef({ id: task.issue_id, identifier: task.issue_identifier }))
    : task.chat_session_id ? paths.chatSession(task.chat_session_id) : null;
  const last = t(($) => $.run_progress.last, { time: new Date(progress.at).toLocaleTimeString() });
  const event = progress.event === "tool_use" ? t(($) => $.run_progress.tool)
    : progress.event === "tool_result" ? t(($) => $.run_progress.result)
    : progress.event === "started" ? t(($) => $.run_progress.started)
    : t(($) => $.run_progress.model);
  return (
    <div className="space-y-2 border-b px-4 py-3 text-caption">
      <p className="font-medium">{summary}</p>
      <p className="text-muted-foreground">{last} · {event} · {t(($) => $.run_progress.note)}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={wait}>{t(($) => $.run_progress.wait)}</Button>
        {href && <Button size="sm" variant="outline" onClick={() => { close(); navigation.push(href); }}>
          {task.issue_id ? t(($) => $.run_progress.issue) : t(($) => $.run_progress.chat)}
        </Button>}
        {task.issue_id && (
          <Button size="sm" variant="destructive" disabled={cancel.isPending} onClick={() => setConfirm(true)}>
            {t(($) => $.run_progress.stop)}
          </Button>
        )}
      </div>
      <TerminateTaskConfirmDialog open={confirm} onOpenChange={setConfirm} showRunningNote onConfirm={() => {
        void cancel.mutateAsync(task.id).then(() => {
          close();
          void client.invalidateQueries({ queryKey: agentTaskSnapshotOptions(wsId).queryKey });
        }, () => toast.error(t(($) => $.execution_log.cancel_failed)));
      }} />
    </div>
  );
}
