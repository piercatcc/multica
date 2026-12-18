import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { useDocDraftStore } from "@multica/core/docs";
import type { Doc } from "@multica/core/types";
import {
  ScrollRestorationProvider,
  type ScrollRestorationAdapter,
} from "../../platform/scroll-restoration";
import { DocPage } from "./doc-page";
import enDocs from "../../locales/en/docs.json";
import enEditor from "../../locales/en/editor.json";
import enIssues from "../../locales/en/issues.json";

// Until an editor shows the doc, the page stands in a readonly copy of it.
const { apiMock, editorProps, toastError } = vi.hoisted(() => ({
  editorProps: { selectionAction: undefined as undefined | { onSelect: () => boolean | void } },
  toastError: vi.fn(),
  apiMock: {
    getDoc: vi.fn(), listDocTree: vi.fn(),
    listDocComments: vi.fn(), listMembers: vi.fn(), listAgents: vi.fn(),
  },
}));
vi.mock("@multica/core/api", () => ({ api: apiMock, ApiError: class extends Error {} }));
vi.mock("@multica/core/hooks", async (original) => ({
  ...await original<object>(), useWorkspaceId: () => "review-ws",
}));
vi.mock("@multica/core/platform", async (original) => ({
  ...await original<object>(), getCurrentWsId: () => "review-ws",
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(vi.fn(), { getState: () => ({ user: { id: "reviewer" } }) }),
}));
vi.mock("@multica/core/paths", async (original) => ({
  ...await original<object>(), useWorkspacePaths: () => ({
    docs: () => "/review/docs", docDetail: (id: string) => `/review/docs/${id}`,
    docFolder: (id: string) => `/review/docs/folders/${id}`,
    docHistory: (id: string) => `/review/docs/${id}/history`,
  }),
}));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Reviewer" }),
}));
vi.mock("../../navigation", () => ({
  useNavigation: () => ({ pathname: "/review/docs/runbook", push: vi.fn(), getShareableUrl: (path: string) => path, searchParams: new URLSearchParams() }),
  AppLink: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("../../editor", () => ({
  ContentEditor: ({ value, onUpdate, selectionAction }: {
    value: string;
    onUpdate: (value: string) => void;
    selectionAction?: { onSelect: () => boolean | void };
  }) => {
    editorProps.selectionAction = selectionAction;
    return (
      <>
        <textarea aria-label="Body" value={value} onChange={(event) => onUpdate(event.target.value)} />
        <div className="ProseMirror" contentEditable suppressContentEditableWarning data-testid="prose">
          <p>{value}</p>
        </div>
      </>
    );
  },
  ReadonlyContent: ({ content }: { content: string }) => <div data-testid="readonly">{content}</div>,
  useEditorUpload: () => ({ uploadWithToast: vi.fn() }),
}));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("../../layout/breadcrumb-header", () => ({
  BreadcrumbHeader: ({ actions }: { actions?: React.ReactNode }) => <header>{actions}</header>,
}));

const doc: Doc = {
  id: "runbook",
  workspaceId: "review-ws",
  folderId: null,
  title: "Release runbook",
  content: "Steps",
  revision: 1,
  versionCount: 1,
  visibility: "workspace",
  ownerId: null,
  createdByType: "member",
  createdById: "reviewer",
  updatedByType: "member",
  updatedById: "reviewer",
  createdAt: "2026-11-18T00:00:00Z",
  updatedAt: "2026-11-18T00:00:00Z",
};
let qc: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  useDocDraftStore.getState().clearDraft();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  apiMock.listDocTree.mockResolvedValue({ folders: [], docs: [doc] });
  apiMock.listDocComments.mockResolvedValue([]);
  apiMock.listMembers.mockResolvedValue([]);
  apiMock.listAgents.mockResolvedValue([]);
});
afterEach(() => { cleanup(); qc.clear(); });

function mount(content: string, children = <DocPage docId={doc.id} />) {
  apiMock.getDoc.mockResolvedValue({ ...doc, content });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en" resources={{ en: { docs: enDocs, editor: enEditor, issues: enIssues } }}>
        {children}
      </I18nProvider>
    </QueryClientProvider>,
  );
}

it("refuses to start a discussion on a selection longer than the server accepts", async () => {
  mount(`Steps ${"x".repeat(4100)}`);
  const paragraph = (await screen.findByTestId("prose")).querySelector("p")!;
  const select = (length: number) => {
    const range = document.createRange();
    range.setStart(paragraph.firstChild!, 0);
    range.setEnd(paragraph.firstChild!, length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    return editorProps.selectionAction!.onSelect();
  };

  expect(select(4001)).toBe(false);
  expect(toastError).toHaveBeenCalledWith("Select up to 4000 characters at a time.");

  toastError.mockClear();
  expect(select(4000)).toBe(true);
  expect(toastError).not.toHaveBeenCalled();
});

it("opens the saved body directly in the editor", async () => {
  mount("Steps");
  expect(await screen.findByLabelText("Body")).toHaveValue("Steps");
  expect(screen.queryByTestId("readonly")).toBeNull();
});

it("restores the document body scroll position when an opted-in tab remounts", async () => {
  let savedTop = 0;
  const adapter: ScrollRestorationAdapter = {
    get: (key) => key === "doc-body" ? { top: savedTop, height: 2000 } : undefined,
    registerScrollRoot: (key, element) => {
      expect(key).toBe("doc-body");
      return () => {
        savedTop = element.scrollTop;
      };
    },
  };
  const page = (
    <ScrollRestorationProvider adapter={adapter}>
      <DocPage docId={doc.id} restoreScroll />
    </ScrollRestorationProvider>
  );
  const scrollRoot = '[data-tab-scroll-root="doc-body"]';
  const first = mount(doc.content, page);
  await screen.findByLabelText("Body");
  const body = first.container.querySelector<HTMLElement>(scrollRoot);
  if (!body) throw new Error("Expected the document body scroll root");
  body.scrollTop = 420;
  first.unmount();

  const reopened = mount(doc.content, page);
  await screen.findByLabelText("Body");
  expect(reopened.container.querySelector<HTMLElement>(scrollRoot)?.scrollTop).toBe(420);
});

it("leaves document scrolling alone without an opt-in", async () => {
  const get = vi.fn();
  const { container } = mount(
    doc.content,
    <ScrollRestorationProvider adapter={{ get }}>
      <DocPage docId={doc.id} />
    </ScrollRestorationProvider>,
  );

  await screen.findByLabelText("Body");
  expect(container.querySelector('[data-tab-scroll-root="doc-body"]')).toBeNull();
  expect(get).not.toHaveBeenCalled();
});

it("shows Saved and data-doc-mode=solo when editing solo", async () => {

  const { container } = mount(doc.content);
  expect(await screen.findByText("Saved")).toBeTruthy();
  expect(container.querySelector('[data-doc-mode="solo"]')).not.toBeNull();
});
