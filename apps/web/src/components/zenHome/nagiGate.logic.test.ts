import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { buildBriefing } from "./nagiGate.logic";

describe("buildBriefing", () => {
  const shell = (id: string, status: string, completedAt: string | null, archived = false) =>
    ({
      id,
      environmentId: "e",
      archivedAt: archived ? completedAt : null,
      latestRun: { status, completedAt },
    }) as unknown as EnvironmentThreadShell;

  it("keeps only work finished in the last day, newest first", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const entries = buildBriefing(
      [
        shell("old", "completed", "2026-12-04T12:00:00.000Z"),
        shell("a", "completed", "2026-12-06T08:00:00.000Z"),
        shell("b", "completed", "2026-12-06T10:00:00.000Z"),
        shell("failed", "failed", "2026-12-06T11:00:00.000Z"),
        shell("archived", "completed", "2026-12-06T11:00:00.000Z", true),
      ],
      now,
    );
    expect(entries.map((entry) => entry.thread.id)).toEqual(["b", "a"]);
  });
});
