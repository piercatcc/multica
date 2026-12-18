"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { useReducedMotion } from "@multica/core/appearance";
import { UI_EASE_IN, UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import {
  History,
  Link as LinkIcon,
  MessageSquare,
  MoreHorizontal,
  FolderInput,
  Trash2,
} from "@multica/ui/icons";
import { toast } from "sonner";
import { copyText } from "@multica/ui/lib/clipboard";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  docDetailOptions,
  docTreeOptions,
  docCommentsOptions,
  folderAncestry,
  isDocNotFound,
} from "@multica/core/docs";
import { useRecentVisitsStore } from "@multica/core/command-bar";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { isImeComposing } from "@multica/core/utils";
import type { Doc } from "@multica/core/types";
import {
  ContentEditor,
  useEditorUpload,
  type ContentEditorRef,
} from "../../editor";
import { ActorAvatar } from "../../common/actor-avatar";
import { BreadcrumbHeader } from "../../layout/breadcrumb-header";
import { AppLink, useNavigation } from "../../navigation";
import { useRestoredScrollRef } from "../../platform/scroll-restoration";
import { useT, useTimeAgo } from "../../i18n";
import { useDocDraft } from "./use-doc-draft";
import { DocOutline, MIN_OUTLINE_HEADINGS, useDocOutline } from "./doc-outline";
import { DocCommentsPanel, groupDocThreads } from "./doc-comments-panel";
import {
  DOC_COMMENT_MAX_QUOTE,
  captureDocAnchor,
  docAnchorTooLong,
  type DocAnchor,
} from "./doc-comment-anchors";
import { useDocCommentHighlights } from "./use-doc-comment-highlights";
import { MoveDialog } from "./move-dialog";
import { DeleteDocDialog } from "./doc-tree";
import { useCanDeleteDoc } from "./use-can-delete-doc";
import { DocNotFound } from "./doc-not-found";

export function DocPage({
  docId,
  restoreScroll = false,
}: {
  docId: string;
  restoreScroll?: boolean;
}) {
  const wsId = useWorkspaceId();
  const { t } = useT("docs");
  const query = useQuery(docDetailOptions(wsId, docId));
  const loadedDocId = query.data?.id ?? null;
  useEffect(() => {
    if (!wsId || !loadedDocId) return;
    useRecentVisitsStore.getState().recordVisit(wsId, { type: "doc", id: loadedDocId });
  }, [wsId, loadedDocId]);
  // Also when it was open: a refetch answered 404 once someone deleted it.
  if (isDocNotFound(query.error)) return <DocNotFound docId={docId} />;
  if (!query.data)
    return (
      <DocPageSkeleton docId={docId}>
        {query.isError ? (
          <Button onClick={() => void query.refetch()}>
            {t(($) => $.editor.retry)}
          </Button>
        ) : null}
      </DocPageSkeleton>
    );
  return <DocEditor key={`${wsId}:${docId}`} doc={query.data} restoreScroll={restoreScroll} />;
}

const DOC_TITLE_CLASS = "text-display-sm font-semibold leading-snug wrap-anywhere";
const BREADCRUMB_FOLDER_CLASS = "min-w-0 max-w-48 truncate";

/**
 * Single-paragraph title input that wraps and grows with its text instead of
 * clipping inside a single line. Uses a CSS grid pseudo-element mirror so the
 * height matches the wrapped text on first paint and across resizes without
 * extra DOM text nodes.
 */
function DocTitleInput({
  value,
  placeholder,
  ariaLabel,
  autoFocus,
  onChange,
  onBlur,
}: {
  value: string;
  placeholder: string;
  ariaLabel: string;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onBlur?: () => void;
}) {
  return (
    <div
      data-replicated-value={value || placeholder}
      className={cn(
        "grid whitespace-pre-wrap",
        DOC_TITLE_CLASS,
        "after:invisible after:pointer-events-none after:col-start-1 after:row-start-1 after:min-w-0 after:content-[attr(data-replicated-value)]",
      )}
    >
      <textarea
        aria-label={ariaLabel}
        rows={1}
        value={value}
        autoFocus={autoFocus}
        maxLength={300}
        placeholder={placeholder}
        onKeyDown={(e) => {
          if (
            (e.key === "Enter" || e.key === "Escape") &&
            !isImeComposing(e.nativeEvent)
          ) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, " "))}
        onBlur={onBlur}
        className={cn(
          "col-start-1 row-start-1 h-full min-w-0 w-full resize-none overflow-hidden border-0 bg-transparent p-0 whitespace-pre-wrap outline-none placeholder:text-muted-foreground",
          DOC_TITLE_CLASS,
        )}
      />
    </div>
  );
}

function DocBodySkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-3", className)}>
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

/**
 * The editor's frame while the doc loads: the header and reading column sit
 * where the loaded page puts them, so nothing moves when the content lands.
 * The tree already knows the title and folder, so those show for real.
 */
function DocPageSkeleton({
  docId,
  children,
}: {
  docId: string;
  children?: React.ReactNode;
}) {
  const { t } = useT("docs");
  const p = useWorkspacePaths();
  const wsId = useWorkspaceId();
  const { data: tree } = useQuery(docTreeOptions(wsId));
  const summary = tree?.docs.find((d) => d.id === docId);
  const ancestors = folderAncestry(tree?.folders ?? [], summary?.folderId ?? null);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <BreadcrumbHeader
        segments={[
          {
            href: p.docs(),
            label: t(($) => $.kb),
          },
          ...ancestors.map((f) => ({
            href: p.docFolder(f.id),
            label: f.title,
            className: BREADCRUMB_FOLDER_CLASS,
          })),
        ]}
        leaf={
          summary ? (
            <span className="min-w-0 truncate">{summary.title || t(($) => $.untitled)}</span>
          ) : (
            <Skeleton className="h-4 w-32" />
          )
        }
      />
      <div className="@container min-h-0 flex-1 overflow-auto">
        <div aria-busy className="mx-auto max-w-4xl px-6 py-8 @3xl:px-16">
          {children ?? (
            <>
              {summary ? (
                <div className={DOC_TITLE_CLASS}>
                  {summary.title || (
                    <span className="text-muted-foreground">{t(($) => $.untitled)}</span>
                  )}
                </div>
              ) : (
                <Skeleton className="h-8 w-2/3" />
              )}
              <div className="mt-3 mb-8 flex items-center gap-2">
                <Skeleton className="size-4 rounded-full" />
                <Skeleton className="h-3.5 w-40" />
              </div>
              <DocBodySkeleton />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
function DocEditor({ doc, restoreScroll }: { doc: Doc; restoreScroll: boolean }) {
  const { t } = useT("docs");
  const p = useWorkspacePaths();
  const wsId = useWorkspaceId();
  const { data: tree } = useQuery(docTreeOptions(wsId));
  const { getActorName } = useActorName();
  const timeAgo = useTimeAgo();
  const { draft, status, tooLong, dirty, change, retry, reload } = useDocDraft(doc);
  const soloEditor = useRef<ContentEditorRef>(null);
  const changeRef = useRef(change);
  changeRef.current = change;
  const flushSoloEditor = useCallback(() => {
    const content = soloEditor.current?.flushPendingUpdate();
    if (content != null) changeRef.current({ content });
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", flushSoloEditor);
    return () => window.removeEventListener("pagehide", flushSoloEditor);
  }, [flushSoloEditor]);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canDelete = useCanDeleteDoc()(doc);
  const ancestors = folderAncestry(tree?.folders ?? [], doc.folderId);
  const author = getActorName(doc.updatedByType, doc.updatedById);
  const { getShareableUrl, searchParams } = useNavigation();
  const copyLink = () => {
    void copyText(getShareableUrl(p.docDetail(doc.id))).then((ok) => {
      if (ok) toast.success(t(($) => $.link_copied));
    });
  };
  const { uploadWithToast } = useEditorUpload();
  const uploadFile = useCallback((file: File) => uploadWithToast(file), [uploadWithToast]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoreScrollRef = useRestoredScrollRef("doc-body");
  const attachScrollRef = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element;
      if (restoreScroll) restoreScrollRef(element);
    },
    [restoreScroll, restoreScrollRef],
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  // Changes when the body switches between the static copy and an editor.
  const outline = useDocOutline(bodyRef, scrollRef, doc.id);
  const showOutline = outline.headings.length >= MIN_OUTLINE_HEADINGS;

  const reduceMotion = useReducedMotion();
  // Discussions. A link from the inbox names one with ?thread=.
  const { data: comments } = useQuery(docCommentsOptions(wsId, doc.id));
  const threads = useMemo(() => groupDocThreads(comments ?? []), [comments]);
  const linkedThread = searchParams.get("thread");
  const [commentsOpen, setCommentsOpen] = useState(!!linkedThread);
  const [activeThread, setActiveThread] = useState<string | null>(linkedThread);
  const [newAnchor, setNewAnchor] = useState<DocAnchor | null>(null);
  useEffect(() => {
    if (!linkedThread) return;
    setCommentsOpen(true);
    setActiveThread(linkedThread);
  }, [linkedThread]);
  const openThreads = threads.filter((th) => !th.root.resolvedAt);
  const anchored = useMemo(
    () =>
      threads
        .filter((th) => !th.root.resolvedAt || th.root.id === activeThread)
        .map((th) => ({
          id: th.root.id,
          quote: th.root.anchorQuote,
          prefix: th.root.anchorPrefix,
          suffix: th.root.anchorSuffix,
        })),
    [threads, activeThread],
  );
  const highlights = useDocCommentHighlights(bodyRef, anchored, activeThread, doc.id);
  const activateThread = (id: string) => {
    setActiveThread(id);
    setCommentsOpen(true);
    highlights.reveal(id);
  };
  const commentAction = useMemo(
    () => ({
      label: t(($) => $.comments.add),
      onSelect: () => {
        const root = bodyRef.current?.querySelector<HTMLElement>(".ProseMirror");
        const anchor = root ? captureDocAnchor(root, window.getSelection()) : null;
        if (!anchor) return false;
        // Say so before the comment is typed, not when it fails to post.
        if (docAnchorTooLong(anchor)) {
          toast.error(t(($) => $.comments.errors.quote_limit, { count: DOC_COMMENT_MAX_QUOTE }));
          return false;
        }
        setNewAnchor(anchor);
        setActiveThread(null);
        setCommentsOpen(true);
        return true;
      },
    }),
    [t],
  );
  // A click inside highlighted text opens its discussion; a click anywhere
  // else in the text lets go of the open one.
  const onBodyClick = () => {
    const selection = window.getSelection();
    if (!selection?.isCollapsed || !selection.anchorNode) return;
    const id = highlights.threadAt(selection.anchorNode, selection.anchorOffset);
    if (id) {
      setActiveThread(id);
      setCommentsOpen(true);
    } else {
      setActiveThread(null);
    }
  };
  const titleValue = draft.title;
  const headerTitle = titleValue.trim() || t(($) => $.untitled);
  const docIssueCreate = useMemo(
    () => ({ docId: doc.id, docTitle: headerTitle }),
    [doc.id, headerTitle],
  );
  const settledMode = status === "saved" && !dirty ? "solo" : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col" data-doc-mode={settledMode}>
      <BreadcrumbHeader
        segments={[
          {
            href: p.docs(),
            label: t(($) => $.kb),
          },
          ...ancestors.map((f) => ({
            href: p.docFolder(f.id),
            label: f.title,
            className: BREADCRUMB_FOLDER_CLASS,
          })),
        ]}
        leaf={
          <TruncatedTooltip content={headerTitle} side="bottom" focusable>
            <span className="min-w-0 truncate">{headerTitle}</span>
          </TruncatedTooltip>
        }
        actions={
          <>
            <span role="status" className="px-1 text-caption text-muted-foreground">
              {status === "error" ? (
                <Button size="xs" variant="ghost" onClick={() => void retry()}>
                  {t(($) => $.editor.save_failed)}
                </Button>
              ) : status === "saving" || (dirty && status === "saved") ? (
                t(($) => $.editor.saving)
              ) : status === "saved" ? (
                t(($) => $.editor.saved)
              ) : null}
            </span>
            <TooltipHint label={t(($) => $.comments.title)} side="bottom">
              <Button
                size={openThreads.length > 0 ? "sm" : "icon-sm"}
                variant="ghost"
                aria-pressed={commentsOpen}
                className={cn(
                  "text-muted-foreground",
                  openThreads.length > 0 && "px-2",
                  commentsOpen && "bg-surface-selected text-foreground",
                )}
                onClick={() => setCommentsOpen((open) => !open)}
              >
                <MessageSquare className="size-4" />
                <span className="sr-only">{t(($) => $.comments.title)}</span>
                {openThreads.length > 0 && (
                  <span className="text-caption tabular-nums">{openThreads.length}</span>
                )}
              </Button>
            </TooltipHint>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t(($) => $.actions.more)}
                  />
                }
              >
                <MoreHorizontal className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={copyLink}>
                  <LinkIcon />
                  {t(($) => $.actions.copy_link)}
                </DropdownMenuItem>
                <DropdownMenuItem render={<AppLink href={p.docHistory(doc.id)} />}>
                  <History />
                  {t(($) => $.actions.history)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setMoving(true)}>
                  <FolderInput />
                  {t(($) => $.actions.move)}
                </DropdownMenuItem>
                {canDelete && (
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => setDeleting(true)}
                  >
                    <Trash2 />
                    {t(($) => $.actions.delete)}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {status === "conflict" && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b bg-warning/10 px-6 py-2 text-body"
        >
          <span className="flex-1">
            {t(($) => $.editor.conflict, { name: author })}
          </span>
          <Button
            size="sm"
            onClick={() => {
              flushSoloEditor();
              void reload();
            }}
          >
            {t(($) => $.editor.reload)}
          </Button>
        </div>
      )}
      {status === "too_long" && tooLong && (
        <div role="alert" className="border-b bg-warning/10 px-6 py-2 text-body">
          {tooLong.actual === undefined
            ? t(($) => $.editor.too_long_uncounted, { max: tooLong.max.toLocaleString() })
            : t(($) => $.editor.too_long, {
                max: tooLong.max.toLocaleString(),
                actual: tooLong.actual.toLocaleString(),
              })}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div
        ref={attachScrollRef}
        data-tab-scroll-root={restoreScroll ? "doc-body" : undefined}
        className="@container min-h-0 min-w-0 flex-1 overflow-auto"
      >
        <div className="flex min-h-full">
          <div className="min-w-0 flex-1">
            <div className="mx-auto max-w-4xl px-6 py-8 @3xl:px-16">
              {draft.backup && (
                <details className="mb-5 rounded-md border p-3 text-body">
                  <summary className="cursor-pointer">
                    {t(($) => $.editor.draft)}
                  </summary>
                  <textarea
                    aria-label={t(($) => $.editor.draft)}
                    readOnly
                    value={`${draft.backup.title}\n\n${draft.backup.content}`}
                    className="mt-2 min-h-40 w-full resize-y rounded-md bg-muted p-2 font-mono text-caption"
                  />
                </details>
              )}
              <DocTitleInput
                ariaLabel={t(($) => $.editor.title_label)}
                value={titleValue}
                // A doc just created from the tree is blank: start in its title.
                autoFocus={!doc.title && !doc.content}
                placeholder={t(($) => $.untitled)}
                onChange={(title) => change({ title })}
              />
              <div className="mt-3 mb-8 flex items-center gap-2 text-caption text-muted-foreground">
                <ActorAvatar
                  actorType={doc.updatedByType}
                  actorId={doc.updatedById}
                  size="xs"
                />
                <span className="truncate">{author}</span>
                <span aria-hidden>·</span>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <AppLink
                        href={p.docHistory(doc.id)}
                        className="shrink-0 underline-offset-3 decoration-faint-foreground hover:text-foreground hover:underline"
                      />
                    }
                  >
                    <time dateTime={doc.updatedAt}>
                      {t(($) => $.edited, { time: timeAgo(doc.updatedAt) })}
                    </time>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {new Date(doc.updatedAt).toLocaleString()}
                    <span className="text-muted-foreground">{t(($) => $.view_history)}</span>
                  </TooltipContent>
                </Tooltip>
              </div>
              <motion.div
                key={doc.id}
                ref={bodyRef}
                onClick={onBodyClick}
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: reduceMotion ? 0 : 0.12, ease: UI_EASE_OUT }}
              >
                <ContentEditor
                  ref={soloEditor}
                  selectionAction={commentAction}
                  docIssueCreate={docIssueCreate}
                  value={draft.content}
                  onUpdate={(content) => change({ content })}
                  flushPendingOnUnmount
                  placeholder={t(($) => $.editor.placeholder)}
                  enableSlashCommands
                  slashCommandMode="blocks"
                  showBlockHandles
                  onUploadFile={uploadFile}
                  className="min-h-80"
                />
              </motion.div>
            </div>
          </div>
          {/* The discussions panel takes the right side; the outline yields. */}
          {showOutline && !commentsOpen && (
            <aside className="hidden w-56 shrink-0 py-8 pr-6 @5xl:block">
              <DocOutline
                headings={outline.headings}
                scrollRef={scrollRef}
                onSelect={outline.scrollTo}
              />
            </aside>
          )}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {commentsOpen && (
          <DocCommentsDrawer key="doc-comments-panel" reduceMotion={reduceMotion}>
            <DocCommentsPanel
              docId={doc.id}
              threads={threads}
              missing={highlights.missing}
              activeId={activeThread}
              draft={newAnchor}
              onActivate={activateThread}
              onDeactivate={() => setActiveThread(null)}
              onDraftDone={(id) => {
                setNewAnchor(null);
                if (id) setActiveThread(id);
              }}
              onClose={() => {
                setCommentsOpen(false);
                setNewAnchor(null);
              }}
            />
          </DocCommentsDrawer>
        )}
      </AnimatePresence>
      </div>
      <MoveDialog
        target={moving ? { kind: "doc", id: doc.id, title: doc.title } : null}
        onOpenChange={setMoving}
      />
      <DeleteDocDialog
        target={deleting ? { kind: "doc", item: doc } : null}
        onOpenChange={setDeleting}
      />
    </div>
  );
}

function DocCommentsDrawer({
  reduceMotion,
  children,
}: {
  reduceMotion: boolean;
  children: React.ReactNode;
}) {
  const isPresent = useIsPresent();
  // The doc column takes its new width in one step and only the drawer moves:
  // animating the width would lay out the whole doc on every frame. On the way
  // out the drawer leaves the flow at once and slides off above the doc.
  return (
    <motion.div
      inert={!isPresent}
      initial={reduceMotion ? false : { x: "100%" }}
      animate={{ x: 0, transition: { duration: reduceMotion ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT } }}
      exit={{ x: "100%", transition: { duration: reduceMotion ? 0 : UI_MOTION_DURATION.micro, ease: UI_EASE_IN } }}
      className={cn("flex h-full shrink-0", !isPresent && "absolute inset-y-0 right-0")}
    >
      {children}
    </motion.div>
  );
}
