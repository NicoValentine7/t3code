import { isListedThreadLineage } from "@t3tools/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";

export interface ZenStatusSummary {
  /** Titles of threads (subagents and delegates included) with a run under way. */
  readonly running: ReadonlyArray<string>;
  /** Titles of listed threads waiting on an approval or an answer from the user. */
  readonly waiting: ReadonlyArray<string>;
}

type ZenStatusThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "title"
  | "archivedAt"
  | "deletedAt"
  | "lineage"
  | "runtime"
  | "remoteWorking"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
>;

export function summarizeZenStatus(
  threads: ReadonlyArray<ZenStatusThread>,
  liveEnvironmentIds: ReadonlySet<string>,
): ZenStatusSummary {
  const running: string[] = [];
  const waiting: string[] = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (!liveEnvironmentIds.has(thread.environmentId)) continue;
    if (threadRuntimeIsActive(thread.runtime) || thread.remoteWorking === true) {
      running.push(thread.title);
    }
    // A subagent's request surfaces on its parent row, so it is counted once there.
    if (!isListedThreadLineage(thread.lineage)) continue;
    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      (thread.pendingSubagentRequest ?? null) !== null
    ) {
      waiting.push(thread.title);
    }
  }
  return { running, waiting };
}
