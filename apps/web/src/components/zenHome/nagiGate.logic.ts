import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

/**
 * How much of T3 the user may read right now.
 * - active: everything.
 * - write_only: nothing can be read; speaking into the mic still files the thought.
 * - briefing: only recently finished work, framed so the user can explain it in their own words.
 */
export type NagiGateMode = "active" | "write_only" | "briefing";

export const NAGI_GATE_MODES: ReadonlyArray<NagiGateMode> = ["active", "write_only", "briefing"];

/** What the user picked by hand. `setAt` lets a schedule step in only after the pick is older. */
export type NagiGateManual = {
  readonly mode: NagiGateMode;
  readonly setAt: string;
};

/**
 * An outside rhythm (break timer, calendar, bedtime) that says which mode should hold now.
 * Returns null when it has no opinion. `since` is when that opinion began, so a later manual
 * pick wins until the schedule changes its mind again.
 */
export type NagiGateSchedule = (
  now: Date,
) => { readonly mode: NagiGateMode; readonly since: Date } | null;

/** The latest decision wins: a manual pick made after the schedule's change, or the schedule. */
export function resolveNagiGateMode(
  manual: NagiGateManual | null,
  scheduled: ReturnType<NagiGateSchedule>,
): NagiGateMode {
  if (scheduled === null) return manual?.mode ?? "active";
  if (manual === null) return scheduled.mode;
  const manualAt = Date.parse(manual.setAt);
  return Number.isFinite(manualAt) && manualAt >= scheduled.since.getTime()
    ? manual.mode
    : scheduled.mode;
}

/**
 * A daily window (local hours, may cross midnight) that holds write_only, e.g. 22 → 6.
 * Ready to plug into `registerNagiGateSchedule`.
 */
export function dailyWriteOnlyWindow(startHour: number, endHour: number): NagiGateSchedule {
  return (now) => {
    const hour = now.getHours();
    const inside =
      startHour <= endHour
        ? hour >= startHour && hour < endHour
        : hour >= startHour || hour < endHour;
    if (!inside) return null;
    const since = new Date(now);
    since.setHours(startHour, 0, 0, 0);
    if (since.getTime() > now.getTime()) since.setDate(since.getDate() - 1);
    return { mode: "write_only", since };
  };
}

export type BriefingEntry = {
  readonly thread: EnvironmentThreadShell;
  readonly completedAt: string;
};

const BRIEFING_WINDOW_MS = 24 * 60 * 60 * 1000;
const BRIEFING_LIMIT = 5;

/** Recently finished, unarchived threads, newest first: the things worth explaining at a meeting. */
export function buildBriefing(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  now: Date,
): ReadonlyArray<BriefingEntry> {
  const entries: Array<BriefingEntry> = [];
  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    const run = thread.latestRun;
    if (run === null || run.status !== "completed" || run.completedAt === null) continue;
    const at = Date.parse(run.completedAt);
    if (!Number.isFinite(at) || now.getTime() - at > BRIEFING_WINDOW_MS) continue;
    entries.push({ thread, completedAt: run.completedAt });
  }
  entries.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  return entries.slice(0, BRIEFING_LIMIT);
}
