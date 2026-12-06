import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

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
