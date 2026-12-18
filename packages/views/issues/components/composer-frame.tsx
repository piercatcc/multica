"use client";

import { useState, type FocusEvent, type MouseEvent, type ReactNode } from "react";
import { FileUploadButton } from "@multica/ui/components/common/file-upload-button";
import { cn } from "@multica/ui/lib/utils";

/**
 * Shared by the issue comment box and thread replies: one line with attach
 * at rest, a toolbar row with recipients and send once focused or
 * written in.
 */

/** Send stays a light tint until there is something to send. */
export const QUIET_SEND_CLASS =
  "disabled:opacity-100 disabled:bg-muted disabled:text-faint-foreground aria-disabled:opacity-100 aria-disabled:bg-muted aria-disabled:text-faint-foreground";

const IDLE_TOOLS = "data-composer-idle-tools";

/**
 * Whether focus is inside the box. Focus on the resting attach button does
 * not count: expanding would unmount the button before its click lands.
 *
 * The page losing focus (a native file dialog, another window) is not focus
 * leaving the box: the browser keeps the box's element active and returns
 * focus to it. Folding then would unmount the file input the open dialog
 * belongs to and drop the chosen file.
 */
export function useComposerFocus() {
  const [focused, setFocused] = useState(false);
  return {
    focused,
    focusProps: {
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (!(event.target as HTMLElement).closest(`[${IDLE_TOOLS}]`)) setFocused(true);
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        const box = event.currentTarget;
        if (box.contains(event.relatedTarget as Node | null)) return;
        if (!document.hasFocus() && box.contains(document.activeElement)) return;
        setFocused(false);
      },
    },
  };
}

/**
 * Pressing attach keeps the caret in the editor. Browsers that
 * do not focus a clicked button (Safari) would otherwise blur to the page and
 * fold an empty box, unmounting attach before its click lands.
 */
export function ComposerTools({ onAttach }: { onAttach: (file: File) => void }) {
  return (
    <span className="contents" onMouseDown={(event) => event.preventDefault()}>
      <FileUploadButton multiple onSelect={onAttach} />
    </span>
  );
}

/** The tools at the end of the one-line box at rest. */
export function ComposerIdleTools({
  onAttach,
  className,
}: {
  onAttach: (file: File) => void;
  className?: string;
}) {
  return (
    <div {...{ [IDLE_TOOLS]: "" }} className={cn("flex shrink-0 items-center gap-1", className)}>
      <ComposerTools onAttach={onAttach} />
    </div>
  );
}

/** A click on the toolbar's empty space must not take focus out of the box and fold it. */
function keepFocus(event: MouseEvent<HTMLElement>) {
  if (!(event.target as HTMLElement).closest("button, a, input, [role='button']")) event.preventDefault();
}

export function ComposerToolbar({
  recipients,
  hasRecipients,
  tools,
  send,
  className,
}: {
  recipients: ReactNode;
  hasRecipients: boolean;
  tools: ReactNode;
  send: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex h-9 items-center gap-1", className)}
      onMouseDown={keepFocus}
    >
      {hasRecipients && (
        <div className="min-w-0 flex-1 overflow-hidden">
          {recipients}
        </div>
      )}
      {!hasRecipients && <div className="flex-1" />}
      {tools}
      {send}
    </div>
  );
}
