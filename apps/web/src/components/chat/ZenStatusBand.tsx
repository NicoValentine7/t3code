import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { HandIcon, LoaderCircleIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { summarizeZenStatus } from "./zenStatus.logic";

const TOOLTIP_TITLE_LIMIT = 6;

function TitleList({ heading, titles }: { heading: string; titles: ReadonlyArray<string> }) {
  // Same-titled threads read as one line; the count on the band stays exact.
  const unique = [...new Set(titles)];
  const shown = unique.slice(0, TOOLTIP_TITLE_LIMIT);
  const rest = unique.length - shown.length;
  return (
    <div className="flex max-w-72 flex-col gap-0.5 text-left">
      <span className="font-medium">{heading}</span>
      {shown.map((title) => (
        <span key={title} className="truncate text-muted-foreground">
          {title}
        </span>
      ))}
      {rest > 0 ? <span className="text-muted-foreground">+{rest}</span> : null}
    </div>
  );
}

function StatusCount({
  icon,
  count,
  label,
  tooltip,
  emphasized,
}: {
  icon: ReactNode;
  count: number;
  label: string;
  tooltip: ReactNode;
  emphasized: boolean;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="status"
          aria-label={label}
          tabIndex={0}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-base tabular-nums [-webkit-app-region:no-drag] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            emphasized
              ? "bg-foreground text-background"
              : count > 0
                ? "bg-muted text-foreground"
                : "text-muted-foreground",
          )}
        />
      }
      label={tooltip}
      side="bottom"
    >
      {icon}
      <span>{count}</span>
    </SharedTooltipTrigger>
  );
}

/** T3 Zen's top band: how many tasks run and how many wait on you, details on hover. */
export function ZenStatusBand({ className }: { className?: string }) {
  const gt = useGT();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const liveEnvironmentIds = useAtomValue(liveShellEnvironmentIdsAtom);
  const { running, waiting } = summarizeZenStatus(threads, liveEnvironmentIds);
  const runningHeading = gt`Running tasks`;
  const waitingHeading = gt`Waiting on you`;

  return (
    <div data-zen-status-band className={cn("flex shrink-0 items-center gap-1", className)}>
      <StatusCount
        icon={
          <LoaderCircleIcon
            aria-hidden
            className={cn("size-4", running.length > 0 && "motion-safe:animate-spin")}
          />
        }
        count={running.length}
        label={`${runningHeading}: ${running.length}`}
        tooltip={
          running.length === 0 ? (
            runningHeading
          ) : (
            <TitleList heading={runningHeading} titles={running} />
          )
        }
        emphasized={false}
      />
      <StatusCount
        icon={<HandIcon aria-hidden className="size-4" />}
        count={waiting.length}
        label={`${waitingHeading}: ${waiting.length}`}
        tooltip={
          waiting.length === 0 ? (
            waitingHeading
          ) : (
            <TitleList heading={waitingHeading} titles={waiting} />
          )
        }
        emphasized={waiting.length > 0}
      />
    </div>
  );
}
