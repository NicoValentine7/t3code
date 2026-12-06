import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ScheduledTaskSchedule, ScheduledTaskUpsertSchedule } from "./scheduledTask.ts";
const decodeUpsertSchedule = Schema.decodeUnknownSync(ScheduledTaskUpsertSchedule);

describe("ScheduledTaskSchedule", () => {
  it("accepts a one-time run only with an offset", () => {
    for (const runAt of ["2026-11-03T09:00Z", "2026-11-03T09:00:00.000-08:00"]) {
      expect(decodeUpsertSchedule({ type: "once", runAt })).toEqual({ type: "once", runAt });
    }
    for (const runAt of [
      "2026-11-03T09:00",
      "2026-13-03T09:00Z",
      "2026-02-30T09:00Z",
      "9999-12-31T23:30-01:00",
      "0000-01-01T00:00+00:01",
      "tomorrow",
    ]) {
      expect(() => decodeUpsertSchedule({ type: "once", runAt })).toThrow();
    }
  });
});

it.each(["literal", "{{body.bad", "{{unknown.field}}"])(
  "rejects invalid dedupe template %s",
  (replayKey) => {
    expect(() => decodeUpsertSchedule({ type: "webhook", dedupe: { replayKey } })).toThrow();
    expect(() =>
      decodeUpsertSchedule({ type: "webhook", dedupe: { coalesceKey: replayKey } }),
    ).toThrow();
  },
);

const decodeSchedule = Schema.decodeUnknownSync(ScheduledTaskSchedule);
it.each(["0 18 28 * *", "*/15 9-17 * * 1-5", "0 9 1 1,4,7,10 *", "0 0 29 2 *", "0 0 31 2 MON"])(
  "accepts cron %s",
  (expression) => {
    const schedule = { type: "cron", expression };
    expect(decodeSchedule(schedule)).toEqual(schedule);
    expect(decodeUpsertSchedule(schedule)).toEqual(schedule);
  },
);
it.each(["* * * * * *", "* * * *", "bad * * * *", "0 0 31 2 *", "0 24 * * *", "* * * * *\u00a0*"])(
  "rejects cron %s",
  (expression) => {
    for (const decode of [decodeSchedule, decodeUpsertSchedule])
      expect(() => decode({ type: "cron", expression })).toThrow();
  },
);
