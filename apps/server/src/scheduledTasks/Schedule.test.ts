import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  currentFixedTimeSlot,
  isMissedFixedTimeRun,
  isSameSchedule,
  nextScheduledRunAt,
} from "./Schedule.ts";

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
  });
});

describe("cron schedules", () => {
  it.each([
    ["0 18 28 * *", "2026-07-01T00:00Z", "2026-07-28T18:00:00.000Z"],
    ["0 9 31 * *", "2026-01-31T09:00Z", "2026-03-31T09:00:00.000Z"],
    ["0 9 31 * *", "2026-03-31T09:00Z", "2026-05-31T09:00:00.000Z"],
    ["0 9 1 1,4,7,10 *", "2026-10-01T09:00Z", "2027-01-01T09:00:00.000Z"],
  ])("advances %s after %s", (expression, from, expected) => {
    const next = nextScheduledRunAt(
      { type: "cron", expression },
      DateTime.makeZonedUnsafe(from, { timeZone: "UTC" }),
    );
    expect(next && DateTime.formatIso(next)).toBe(expected);
  });

  it("recovers only the latest eligible minute in a frequent cron schedule", () => {
    const now = DateTime.makeZonedUnsafe("2026-11-01T09:07:30Z", { timeZone: "UTC" });
    const slot = currentFixedTimeSlot({ type: "cron", expression: "*/3 * * * *" }, now);
    expect(slot && DateTime.formatIso(slot)).toBe("2026-11-01T09:06:00.000Z");
  });

  it("uses the earlier New York fall-back slot and preserves the zone for the next run", () => {
    const schedule = { type: "cron", expression: "30 1 * * SUN" } as const;
    const first = nextScheduledRunAt(
      schedule,
      DateTime.makeZonedUnsafe("2026-11-01T05:00Z", { timeZone: "America/New_York" }),
    );
    expect(first && DateTime.formatIso(first)).toBe("2026-11-01T05:30:00.000Z");
    const second = first && nextScheduledRunAt(schedule, first);
    expect(second && DateTime.formatIso(second)).toBe("2026-11-08T06:30:00.000Z");
  });
  it("compares the parsed fields and applies the ten-minute grace period", () => {
    const schedule = { type: "cron", expression: "0  9 * * 0" } as const;
    expect(isSameSchedule(schedule, { type: "cron", expression: "0 9 * * 7" })).toBe(true);
    expect(isSameSchedule(schedule, { type: "cron", expression: "0 10 * * 0" })).toBe(false);
    const due = DateTime.makeUnsafe("2026-11-01T09:00Z");
    expect(isMissedFixedTimeRun(schedule, due, DateTime.addDuration(due, 600_000))).toBe(false);
    expect(isMissedFixedTimeRun(schedule, due, DateTime.addDuration(due, 600_001))).toBe(true);
  });
});
