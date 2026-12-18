import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider } from "@multica/core/i18n/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import enEditor from "../locales/en/editor.json";

const mockToastError = vi.hoisted(() => vi.fn());
const mockUploadFile = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({
  toast: { error: mockToastError },
}));

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return { ApiError: actual.ApiError, api: { uploadFile: mockUploadFile } };
});

// The storage notice reads the caller's role; outside a workspace route it
// has none and shows the member copy.
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (state: { user: null }) => unknown) => select({ user: null }),
}));

import { useEditorUpload } from "./use-editor-upload";

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider locale="en" resources={{ en: { editor: enEditor } }}>
        {children}
      </I18nProvider>
    </QueryClientProvider>
  );
}

describe("useEditorUpload", () => {
  beforeEach(() => {
    mockToastError.mockReset();
    mockUploadFile.mockReset();
  });

  it("toasts the filename and reason when an upload fails", async () => {
    mockUploadFile.mockRejectedValue(new Error("Network unreachable"));
    const { result } = renderHook(() => useEditorUpload(), { wrapper });

    let returned: unknown;
    await act(async () => {
      returned = await result.current.uploadWithToast(
        new File(["x"], "diagram.png", { type: "image/png" }),
      );
    });

    // Null is what tells the editor extension to drop the placeholder.
    expect(returned).toBeNull();
    expect(mockToastError).toHaveBeenCalledWith(
      "Couldn't upload diagram.png: Network unreachable",
    );
  });

  it("surfaces the size-limit rejection by name too", async () => {
    const { result } = renderHook(() => useEditorUpload(), { wrapper });
    // The 100 MB guard throws before any request goes out.
    const huge = new File(["x"], "huge.mov", { type: "video/quicktime" });
    Object.defineProperty(huge, "size", { value: 200 * 1024 * 1024 });

    await act(async () => {
      await result.current.uploadWithToast(huge);
    });

    expect(mockToastError).toHaveBeenCalledWith(
      "Couldn't upload huge.mov: File exceeds 100 MB limit",
    );
  });

  it("does not toast on a successful upload", async () => {
    mockUploadFile.mockResolvedValue({
      id: "att-1",
      url: "https://cdn.example/att-1.png",
      markdown_url: "https://api.example/api/attachments/att-1/download",
      filename: "ok.png",
    });
    const { result } = renderHook(() => useEditorUpload(), { wrapper });

    await act(async () => {
      await result.current.uploadWithToast(new File(["x"], "ok.png", { type: "image/png" }));
    });

    expect(mockToastError).not.toHaveBeenCalled();
  });

  // MUL-9489: a storage refusal says what happened and what to do, not the
  // server's raw message.

});
