import { describe, expect, it } from "vite-plus/test";

import { zenComposerVisible } from "../../zenSlimStore";
import { summarizeZenStatus } from "./zenStatus.logic";

type Thread = Parameters<typeof summarizeZenStatus>[0][number];

function thread(overrides: Partial<Record<keyof Thread, unknown>> & { title: string }): Thread {
  return {
    environmentId: "env-1",
    archivedAt: null,
    deletedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t" },
    runtime: null,
    remoteWorking: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    ...overrides,
  } as unknown as Thread;
}

const live = new Set(["env-1"]);

describe("summarizeZenStatus", () => {
  it("counts running threads, subagents included", () => {
    const summary = summarizeZenStatus(
      [
        thread({ title: "main", runtime: { status: "running" } }),
        thread({
          title: "child",
          runtime: { status: "starting" },
          lineage: { parentThreadId: "p", relationshipToParent: "subagent", rootThreadId: "p" },
        }),
        thread({ title: "idle", runtime: { status: "idle" } }),
        thread({ title: "remote", remoteWorking: true }),
      ],
      live,
    );
    expect(summary.running).toEqual(["main", "child", "remote"]);
  });

  it("counts listed threads waiting on the user once", () => {
    const summary = summarizeZenStatus(
      [
        thread({ title: "approval", hasPendingApprovals: true }),
        thread({ title: "question", hasPendingUserInput: true }),
        thread({ title: "parent", pendingSubagentRequest: "approval" }),
        thread({
          title: "subagent",
          hasPendingApprovals: true,
          lineage: { parentThreadId: "p", relationshipToParent: "subagent", rootThreadId: "p" },
        }),
      ],
      live,
    );
    expect(summary.waiting).toEqual(["approval", "question", "parent"]);
  });

  it("skips archived threads and offline environments", () => {
    const summary = summarizeZenStatus(
      [
        thread({ title: "archived", archivedAt: "2026-01-01", runtime: { status: "running" } }),
        thread({ title: "offline", environmentId: "env-2", hasPendingApprovals: true }),
      ],
      live,
    );
    expect(summary).toEqual({ running: [], waiting: [] });
  });
});

describe("zenComposerVisible", () => {
  const base = {
    revealed: false,
    awaitingDecision: false,
    draftHero: false,
    editingQueuedRun: false,
  };

  it("hides the composer in the normal thread view", () => {
    expect(zenComposerVisible(base)).toBe(false);
  });

  it("shows it for decisions, new drafts, queue edits and the escape hatch", () => {
    expect(zenComposerVisible({ ...base, awaitingDecision: true })).toBe(true);
    expect(zenComposerVisible({ ...base, draftHero: true })).toBe(true);
    expect(zenComposerVisible({ ...base, editingQueuedRun: true })).toBe(true);
    expect(zenComposerVisible({ ...base, revealed: true })).toBe(true);
  });
});
