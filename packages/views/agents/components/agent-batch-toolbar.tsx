"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Archive, ArchiveRestore, Loader2, SquareTerminal } from "@multica/ui/icons";
import { useT } from "../../i18n";
import { CollectionBatchBar } from "../../layout/collection-list";
import { AgentBulkEnvDialog } from "./agent-bulk-env-dialog";
import type { AgentListRow } from "./agents-page";

export function AgentBatchToolbar({
  rows,
  onClear,
}: {
  rows: AgentListRow[];
  onClear: () => void;
}) {
  const { t } = useT("agents");
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [envOpen, setEnvOpen] = useState(false);
  // Remounts the env dialog on every open so it never shows the last draft.
  const [envDialogKey, setEnvDialogKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const allManageable = rows.every((r) => r.canManage);
  // Env follows the same rule as canManage (agent owner or workspace
  // owner/admin); the server skips the rest of the selection.
  const anyManageable = rows.some((r) => r.canManage);
  const anyActive = rows.some((r) => !r.agent.archived_at);
  const anyArchived = rows.some((r) => !!r.agent.archived_at);

  const invalidate = () =>
    qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });


  useEffect(() => {
    if (rows.length > 0) return;
    setConfirmArchive(false);
    setEnvOpen(false);
  }, [rows.length]);

  const runBatch = async (
    fn: (id: string) => Promise<unknown>,
    targets: AgentListRow[],
  ): Promise<{ succeeded: number; failed: number }> => {
    setBusy(true);
    const settled = await Promise.allSettled(
      targets.map((row) => fn(row.agent.id)),
    );
    const failed = settled.filter((s) => s.status === "rejected").length;
    const succeeded = settled.length - failed;
    invalidate();
    onClear();
    setBusy(false);
    if (failed > 0) {
      const reasons = settled.flatMap((s) =>
        s.status === "rejected" ? [s.reason as unknown] : [],
      );
      const first = reasons[0];
      toast.error(
        first instanceof Error ? first.message : String(first),
      );
    }
    return { succeeded, failed };
  };

  return (
    <>
      <CollectionBatchBar count={rows.length} onClear={onClear}>
        {anyArchived && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!allManageable || busy}
            onClick={() =>
              runBatch(
                (id) => api.restoreAgent(id),
                rows.filter((r) => !!r.agent.archived_at),
              )
            }
          >
            <ArchiveRestore className="mr-1 size-3.5" />
            {t(($) => $.row_actions.restore)}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={!anyManageable || busy}
          onClick={() => {
            setEnvDialogKey((key) => key + 1);
            setEnvOpen(true);
          }}
        >
          <SquareTerminal className="mr-1 size-3.5" />
          {t(($) => $.row_actions.set_env)}
        </Button>
        {/* Archive sits last: it is the destructive action, kept furthest from
            the other batch actions. */}
        {anyActive && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!allManageable || busy}
            onClick={() => setConfirmArchive(true)}
          >
            <Archive className="mr-1 size-3.5" />
            {t(($) => $.row_actions.archive)}
          </Button>
        )}
      </CollectionBatchBar>

      {/* Archive confirm dialog */}
      {rows.length > 0 && <Dialog open={confirmArchive} onOpenChange={setConfirmArchive}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="break-all">
              {t(($) => $.row_actions.archive_dialog_title, {
                name:
                  rows.length === 1 && rows[0]
                    ? rows[0].agent.name
                    : String(rows.length),
              })}
            </DialogTitle>
            <DialogDescription>
              {t(($) => $.row_actions.archive_dialog_description)}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmArchive(false)}
            >
              {t(($) => $.row_actions.archive_dialog_cancel)}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={async () => {
                await runBatch(
                  (id) => api.archiveAgent(id),
                  rows.filter((r) => !r.agent.archived_at),
                );
                setConfirmArchive(false);
              }}
            >
              {busy ? (
                <Loader2 className="mr-1 size-3.5 animate-spin motion-reduce:animate-none" />
              ) : null}
              {t(($) => $.row_actions.archive_dialog_confirm)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}

      {rows.length > 0 && (
        <AgentBulkEnvDialog
          key={envDialogKey}
          open={envOpen}
          onOpenChange={setEnvOpen}
          rows={rows}
          onApplied={() => {
            setEnvOpen(false);
            onClear();
          }}
        />
      )}

    </>
  );
}
