import { useGT } from "gt-react";
import { ExpandIcon, ShrinkIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { toggleDesktopWindowMode, useDesktopWindowMode } from "../../lib/desktopWindowMode";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Matches TOGGLE_WINDOW_MODE_ACCELERATOR in the desktop application menu. */
const SHORTCUT_LABEL = "⌘⌥F";

/** T3 Zen: one icon that grows the glass companion into the focus window and back. */
export function WindowModeToggle({ className }: { className?: string }) {
  const gt = useGT();
  const state = useDesktopWindowMode();
  if (state === null) return null;
  const compact = state.mode === "companion";
  const label = compact ? gt`Focus view` : gt`Back to compact window`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          data-window-mode-toggle
          aria-label={label}
          aria-pressed={!compact}
          onClick={toggleDesktopWindowMode}
          className={cn(
            "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground [-webkit-app-region:no-drag] outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            className,
          )}
        />
      }
      label={`${label} (${SHORTCUT_LABEL})`}
      side="bottom"
    >
      {compact ? (
        <ExpandIcon aria-hidden className="size-4" />
      ) : (
        <ShrinkIcon aria-hidden className="size-4" />
      )}
    </SharedTooltipTrigger>
  );
}
