import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  BookOpenIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  LockKeyholeOpenIcon,
  MessageCircleQuestionIcon,
  MoonIcon,
  SunIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useScratchProject } from "../../hooks/useScratchProject";
import { cn } from "~/lib/utils";
import { useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useCommanderVoiceSend } from "../../voice/useCommanderVoiceSend";
import { ZenVoiceButton, zenVoiceSupported } from "../chat/ZenVoiceButton";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { buildBriefing, type BriefingEntry, type NagiGateMode } from "./nagiGate.logic";
import { useNagiGateMode } from "./useNagiGateMode";

type Gt = ReturnType<typeof useGT>;

const MODE_ICON: Record<NagiGateMode, LucideIcon> = {
  active: SunIcon,
  write_only: MoonIcon,
  briefing: BookOpenIcon,
};

function modeLabel(mode: NagiGateMode, gt: Gt): string {
  switch (mode) {
    case "active":
      return gt`Normal: see everything`;
    case "write_only":
      return gt`Rest: hide everything, speaking still saves ideas`;
    case "briefing":
      return gt`Briefing: only recent changes, to explain them yourself`;
  }
}

/** Icon-only mode switch for the top-right of the home screen. */
export function NagiGateSwitch() {
  const gt = useGT();
  const [mode, setMode] = useNagiGateMode();
  return (
    <div role="radiogroup" aria-label={gt`Screen mode`} className="flex items-center gap-0.5">
      {(["active", "briefing", "write_only"] as const).map((option) => {
        const Icon = MODE_ICON[option];
        const label = modeLabel(option, gt);
        const selected = option === mode;
        return (
          <SharedTooltipTrigger
            key={option}
            render={
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={label}
                onClick={() => setMode(option)}
                className={cn(
                  "inline-flex size-9 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              />
            }
            label={label}
          >
            <Icon className="size-5" />
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

const RELEASE_HOLD_MS = 3000;

/**
 * Full-screen shutter for rest time. Nothing from T3 can be read behind it. The mic still
 * files a thought as a new thread without opening it, and leaving takes a 3-second hold.
 */
export function NagiWriteOnlyGate() {
  const gt = useGT();
  const [, setMode] = useNagiGateMode();
  const { autoThreadEnvironmentId } = useScratchProject();
  const sendCommanderVoice = useCommanderVoiceSend();
  const [saved, setSaved] = useState(false);

  const prepare = () => {
    const environmentId = autoThreadEnvironmentId(null);
    setSaved(false);
    return environmentId === null
      ? { ok: false as const, reason: gt`No connected machine can take this yet` }
      : { ok: true as const, target: environmentId };
  };

  const deliver = async (text: string, environmentId: EnvironmentId) => {
    const refused = await sendCommanderVoice(text, {
      originId: environmentId,
      stayOnScreen: true,
    });
    if (refused === null) setSaved(true);
    return refused;
  };

  return (
    <div
      role="main"
      aria-label={gt`Resting`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-background px-4"
    >
      <MoonIcon aria-hidden className="size-8 text-muted-foreground" />
      {zenVoiceSupported ? <ZenVoiceButton prepare={prepare} deliver={deliver} /> : null}
      <p aria-live="polite" className="min-h-6 text-base text-muted-foreground">
        {saved ? gt`Saved. You can look at it after your break.` : ""}
      </p>
      <div className="absolute right-4 bottom-6">
        <HoldToRelease label={gt`Hold 3 seconds to end rest`} onRelease={() => setMode("active")} />
      </div>
    </div>
  );
}

function HoldToRelease({ label, onRelease }: { label: string; onRelease: () => void }) {
  const timerRef = useRef<number | null>(null);
  const [holding, setHolding] = useState(false);
  const stop = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setHolding(false);
  };
  const start = () => {
    stop();
    setHolding(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setHolding(false);
      onRelease();
    }, RELEASE_HOLD_MS);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Unmount must drop a pending release so it cannot fire after the gate is gone.
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          onPointerDown={start}
          onPointerUp={stop}
          onPointerLeave={stop}
          onPointerCancel={stop}
          onKeyDown={(event) => {
            if ((event.key === " " || event.key === "Enter") && !event.repeat) start();
          }}
          onKeyUp={stop}
          onContextMenu={(event) => event.preventDefault()}
          className={cn(
            "inline-flex size-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            holding ? "bg-muted text-foreground" : "text-muted-foreground/60 hover:bg-muted",
          )}
        />
      }
      label={label}
    >
      <LockKeyholeOpenIcon className="size-5" />
    </SharedTooltipTrigger>
  );
}

type BriefingNote = { readonly why: string; readonly risk: string };
const BriefingNotesSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ why: Schema.String, risk: Schema.String }),
);
const EMPTY_NOTES: Record<string, BriefingNote> = {};

/** Meeting prep: recent finished work only, with room to put why and risk in your own words. */
export function NagiBriefingBoard() {
  const gt = useGT();
  const threads = useVisibleThreadShells();
  const [now] = useState(() => new Date());
  const entries = buildBriefing(threads, now);
  const [notes, setNotes] = useLocalStorage(
    "t3code.nagiBriefingNotes",
    EMPTY_NOTES,
    BriefingNotesSchema,
  );

  if (entries.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground">
        <BookOpenIcon aria-hidden className="size-8" />
        <p className="text-base">{gt`Nothing finished in the last day`}</p>
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-4">
      {entries.map((entry) => {
        const key = `${entry.thread.environmentId}:${entry.thread.id}`;
        const note = notes[key] ?? { why: "", risk: "" };
        const update = (patch: Partial<BriefingNote>) =>
          setNotes((current) => ({ ...current, [key]: { ...note, ...patch } }));
        return <BriefingCard key={key} entry={entry} note={note} onChange={update} />;
      })}
    </ul>
  );
}

function BriefingCard({
  entry,
  note,
  onChange,
}: {
  entry: BriefingEntry;
  note: BriefingNote;
  onChange: (patch: Partial<BriefingNote>) => void;
}) {
  const gt = useGT();
  const { thread } = entry;
  const openLabel = gt`Open the thread`;
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-muted/60 p-4">
      <div className="flex items-start gap-3">
        <SharedTooltipTrigger render={<span className="mt-0.5" />} label={gt`What changed`}>
          <FileDiffIcon className="size-5 text-muted-foreground" />
        </SharedTooltipTrigger>
        <div className="min-w-0 flex-1">
          <p className="text-base font-medium text-foreground">{thread.title}</p>
          {thread.goal ? (
            <p className="mt-1 text-sm text-muted-foreground">{thread.goal.objective}</p>
          ) : null}
        </div>
        <SharedTooltipTrigger
          render={
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
              aria-label={openLabel}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={openLabel}
        >
          <ExternalLinkIcon className="size-4" />
        </SharedTooltipTrigger>
      </div>
      {/* Free text is the point here: the user rehearses the explanation in their own words. */}
      <BriefingField
        icon={MessageCircleQuestionIcon}
        label={gt`Why it was done this way`}
        value={note.why}
        onChange={(why) => onChange({ why })}
      />
      <BriefingField
        icon={TriangleAlertIcon}
        label={gt`What happens if it breaks`}
        value={note.risk}
        onChange={(risk) => onChange({ risk })}
      />
    </li>
  );
}

function BriefingField({
  icon: Icon,
  label,
  value,
  onChange,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-start gap-3">
      <SharedTooltipTrigger render={<span className="mt-2" />} label={label}>
        <Icon className="size-5 text-muted-foreground" />
      </SharedTooltipTrigger>
      <textarea
        aria-label={label}
        placeholder={label}
        value={value}
        rows={2}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-12 flex-1 resize-y rounded-xl bg-background px-3 py-2 text-base text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
    </label>
  );
}
