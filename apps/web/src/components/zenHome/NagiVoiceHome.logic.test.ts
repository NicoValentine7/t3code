import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { buildHomeBoard } from "./NagiVoiceHome.logic";

const shell = (overrides: Partial<EnvironmentThreadShell>) =>
  ({
    id: "t",
    environmentId: "e",
    title: "t",
    updatedAt: "2026-12-06T00:00:00.000Z",
    archivedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    runtime: null,
    blockedOnThreadWait: false,
    connectionPhase: "connected",
    remoteWorking: false,
    latestRun: null,
    ...overrides,
  }) as unknown as EnvironmentThreadShell;

describe("buildHomeBoard", () => {
  it("puts approvals in Needs you and running work in the background list", () => {
    const board = buildHomeBoard([
      shell({ id: "approval" as never, hasPendingApprovals: true }),
      shell({ id: "busy" as never, remoteWorking: true }),
      shell({ id: "idle" as never }),
    ]);
    expect(board.attention.map((entry) => [entry.thread.id, entry.kind])).toEqual([
      ["approval", "approval"],
    ]);
    expect(board.working.map((entry) => [entry.thread.id, entry.kind])).toEqual([
      ["busy", "working"],
    ]);
  });

  it("drops archived threads", () => {
    const board = buildHomeBoard([
      shell({ hasPendingApprovals: true, archivedAt: "2026-12-06T00:00:00.000Z" }),
    ]);
    expect(board.attention).toEqual([]);
  });
});
