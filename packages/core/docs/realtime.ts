import type { QueryClient } from "@tanstack/react-query";
import type { Doc, DocTree } from "../types";
import { docKeys } from "./queries";
import { DocSummarySchema } from "./schemas";

// A version change invalidates the Markdown body. Metadata-only changes
// can be applied immediately without touching an open draft.
export function applyDocUpdated(qc: QueryClient, wsId: string, payload: unknown) {
  const event = payload as { doc?: unknown; version?: unknown } | undefined;
  const parsed = DocSummarySchema.safeParse(event?.doc);
  if (!parsed.success) {
    void qc.invalidateQueries({ queryKey: docKeys.all(wsId) });
    return;
  }
  const summary = parsed.data;

  const tree = qc.getQueryData<DocTree>(docKeys.tree(wsId));
  if (tree) {
    const known = tree.docs.find((doc) => doc.id === summary.id);
    if (!known) void qc.invalidateQueries({ queryKey: docKeys.tree(wsId) });
    else if (summary.revision >= known.revision) {
      qc.setQueryData<DocTree>(docKeys.tree(wsId), {
        ...tree,
        docs: tree.docs.map((doc) => (doc.id === summary.id ? summary : doc)),
      });
    }
  }

  const detailKey = docKeys.detail(wsId, summary.id);
  const detail = qc.getQueryData<Doc>(detailKey);
  if (detail && summary.revision >= detail.revision) {
    if (summary.revision === detail.revision) {
      qc.setQueryData<Doc>(detailKey, { ...detail, ...summary });
    } else {
      void qc.invalidateQueries({ queryKey: detailKey });
    }
  }

  // Every write that adds or extends a version names it; a move does not.
  if (typeof event?.version === "number") {
    void qc.invalidateQueries({ queryKey: docKeys.versions(wsId, summary.id) });
    void qc.invalidateQueries({ queryKey: docKeys.version(wsId, summary.id, event.version) });
  }
}

/**
 * Applies a `doc_folder:updated` event to the cache. Ordinary renames/reorders
 * only affect the tree; a folder-level visibility transition (publish or
 * reclaim) cascades to every doc inside the folder, so invalidate all doc
 * queries in the workspace so open tabs drop revoked content or pick up the
 * new visibility immediately.
 */
export function applyDocFolderUpdated(
  qc: QueryClient,
  wsId: string,
  payload: unknown,
) {
  const event = payload as { visibility_changed?: unknown } | undefined;
  if (event?.visibility_changed === true) {
    void qc.invalidateQueries({ queryKey: docKeys.all(wsId) });
    return;
  }
  void qc.invalidateQueries({ queryKey: docKeys.tree(wsId) });
}
