import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { buildBriefing, dailyWriteOnlyWindow, resolveNagiGateMode } from "./nagiGate.logic";

describe("resolveNagiGateMode", () => {
  const since = new Date("2026-12-06T22:00:00");

  it("lets the schedule override an older manual pick, and a newer pick override the schedule", () => {
    const scheduled = { mode: "write_only" as const, since };
    expect(resolveNagiGateMode({ mode: "active", setAt: "2026-12-06T21:00:00" }, scheduled)).toBe(
      "write_only",
    );
    expect(resolveNagiGateMode({ mode: "active", setAt: "2026-12-06T22:30:00" }, scheduled)).toBe(
      "active",
    );
    expect(resolveNagiGateMode(null, null)).toBe("active");
  });
});

describe("dailyWriteOnlyWindow", () => {
  it("holds write_only across midnight and starts at the window's opening hour", () => {
    const night = dailyWriteOnlyWindow(22, 6);
    const early = night(new Date("2026-12-07T03:00:00"));
    expect(early?.mode).toBe("write_only");
    expect(early?.since.getDate()).toBe(6);
    expect(night(new Date("2026-12-07T12:00:00"))).toBeNull();
  });
});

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
