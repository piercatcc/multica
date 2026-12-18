"use client";
import { useCallback, useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { docCommentsOptions, docDetailOptions } from "@multica/core/docs";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { useWarmRoute } from "../../navigation";

/** A pointer passing over a list is not heading for every row in it. */
const HOVER_INTENT_MS = 80;

export function prefetchDocData(
  qc: QueryClient,
  wsId: string,
  docId: string,
): void {
  if (!wsId || !docId) return;
  void qc.prefetchQuery(docDetailOptions(wsId, docId));
  void qc.prefetchQuery(docCommentsOptions(wsId, docId));
}

/** Loads the doc page's code before the first doc is opened (see `useWarmRoute`). */
export function useWarmDocPage(docId: string | undefined) {
  const p = useWorkspacePaths();
  useWarmRoute("doc", docId ? p.docDetail(docId) : null);
}

export function usePrefetchDoc() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const prefetch = useCallback(
    (docId: string) => {
      prefetchDocData(qc, wsId, docId);
    },
    [qc, wsId],
  );

  return useCallback(
    (docId: string) => ({
      onMouseEnter: () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => prefetch(docId), HOVER_INTENT_MS);
      },
      onMouseLeave: () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
      },
      onFocus: () => prefetch(docId),
    }),
    [prefetch],
  );
}
