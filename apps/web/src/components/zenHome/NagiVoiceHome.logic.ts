import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

export type HomeAttentionKind = "approval" | "input" | "limited" | "failed" | "offline";
export type HomeWorkingKind = "working" | "waiting" | "connecting";

export type HomeThreadEntry<K> = {
  readonly thread: EnvironmentThreadShell;
  readonly kind: K;
};

export type HomeBoard = {
  readonly attention: ReadonlyArray<HomeThreadEntry<HomeAttentionKind>>;
  readonly working: ReadonlyArray<HomeThreadEntry<HomeWorkingKind>>;
};

function attentionKind(status: ThreadListStatus): HomeAttentionKind | null {
  switch (status) {
    case "approval":
      return "approval";
    case "input":
    case "request":
      return "input";
    case "limited":
      return "limited";
    case "failed":
      return "failed";
    case "offline":
      return "offline";
    default:
      return null;
  }
}

function workingKind(status: ThreadListStatus): HomeWorkingKind | null {
  switch (status) {
    case "working":
      return "working";
    case "waiting":
      return "waiting";
    case "preparing":
    case "connecting":
    case "reconnecting":
      return "connecting";
    default:
      return null;
  }
}

const ATTENTION_ORDER: Record<HomeAttentionKind, number> = {
  limited: 0,
  failed: 1,
  approval: 2,
  input: 3,
  offline: 4,
};

const byRecent = (a: EnvironmentThreadShell, b: EnvironmentThreadShell) =>
  b.updatedAt.localeCompare(a.updatedAt);

/** Splits live threads into what needs the user now and what is still running unattended. */
export function buildHomeBoard(threads: ReadonlyArray<EnvironmentThreadShell>): HomeBoard {
  const attention: Array<HomeThreadEntry<HomeAttentionKind>> = [];
  const working: Array<HomeThreadEntry<HomeWorkingKind>> = [];
  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    const status = resolveThreadListRowStatus(thread);
    const needs = attentionKind(status);
    if (needs !== null) {
      attention.push({ thread, kind: needs });
      continue;
    }
    const running = workingKind(status);
    if (running !== null) working.push({ thread, kind: running });
  }
  attention.sort(
    (a, b) => ATTENTION_ORDER[a.kind] - ATTENTION_ORDER[b.kind] || byRecent(a.thread, b.thread),
  );
  working.sort((a, b) => byRecent(a.thread, b.thread));
  return { attention, working };
}
