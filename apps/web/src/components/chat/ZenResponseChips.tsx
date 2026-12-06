import { useGT } from "gt-react";
import { ImageIcon, ListTreeIcon, MessageSquareTextIcon, ChevronsDownUpIcon } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref } from "react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ZenDigest } from "./zenDigest.logic";

const CHIP_FOCUSABLE = "a[href], button:not([disabled]), [role='button'][tabindex]";

/** `←` / `→` walk the chips (file links included); the row behaves as one toolbar. */
function onZenChipRowKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const chips = [...event.currentTarget.querySelectorAll<HTMLElement>(CHIP_FOCUSABLE)];
  const index = chips.findIndex((chip) => chip.contains(document.activeElement));
  if (index === -1 || chips.length < 2) return;
  event.preventDefault();
  const step = event.key === "ArrowRight" ? 1 : -1;
  chips[(index + step + chips.length) % chips.length]?.focus();
}

function ZenChipButton({
  label,
  onClick,
  pressed,
  children,
  buttonRef,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <button
          ref={buttonRef}
          type="button"
          aria-label={label}
          {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
          onClick={onClick}
          className={cn(
            "inline-flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1 rounded-full px-2 text-sm tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            pressed
              ? "bg-foreground text-background"
              : "bg-muted text-foreground ring-1 ring-inset ring-border hover:bg-accent",
          )}
        />
      }
      label={label}
      side="bottom"
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/**
 * The evidence row under a short response: the files it links (as the same chips the full text
 * shows), its tool activity, its images, and the in-place full text. Nothing here is generated.
 */
export function ZenResponseChips({
  digest,
  fileLinks,
  expanded,
  onToggleExpanded,
  turnFoldOpen,
  onToggleTurnFold,
  toggleRef,
}: {
  digest: ZenDigest;
  /** The message's own file links, rendered by the markdown renderer. */
  fileLinks: ReactNode;
  expanded: boolean;
  onToggleExpanded: () => void;
  /** Undefined when the turn has no folded activity. */
  turnFoldOpen: boolean | undefined;
  onToggleTurnFold: () => void;
  toggleRef?: Ref<HTMLButtonElement> | undefined;
}) {
  const gt = useGT();
  return (
    <div
      role="toolbar"
      aria-label={gt`Response evidence`}
      data-zen-response-chips
      onKeyDown={onZenChipRowKeyDown}
      className="mt-2 flex flex-wrap items-center gap-1.5"
    >
      {!expanded && digest.files.length > 0 ? (
        <div className="min-w-0 [&_p]:m-0 [&_p]:inline">{fileLinks}</div>
      ) : null}
      {turnFoldOpen === undefined ? null : (
        <ZenChipButton
          label={gt`Tool activity for this turn`}
          pressed={turnFoldOpen}
          onClick={onToggleTurnFold}
        >
          <ListTreeIcon aria-hidden className="size-4" />
        </ZenChipButton>
      )}
      {!expanded && digest.images.length > 0 ? (
        <ZenChipButton label={gt`Show images`} onClick={onToggleExpanded}>
          <ImageIcon aria-hidden className="size-4" />
          {digest.images.length > 1 ? <span>{digest.images.length}</span> : null}
        </ZenChipButton>
      ) : null}
      <ZenChipButton
        buttonRef={toggleRef}
        label={expanded ? gt`Collapse (Esc)` : gt`Show full response`}
        pressed={expanded}
        onClick={onToggleExpanded}
      >
        {expanded ? (
          <ChevronsDownUpIcon aria-hidden className="size-4" />
        ) : (
          <MessageSquareTextIcon aria-hidden className="size-4" />
        )}
      </ZenChipButton>
    </div>
  );
}
