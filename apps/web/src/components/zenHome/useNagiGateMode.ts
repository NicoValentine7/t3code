import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import {
  NAGI_GATE_MODES,
  resolveNagiGateMode,
  type NagiGateManual,
  type NagiGateMode,
  type NagiGateSchedule,
} from "./nagiGate.logic";

const STORAGE_KEY = "t3code.nagiGateMode";
const ManualSchema = Schema.NullOr(
  Schema.Struct({ mode: Schema.Literals(NAGI_GATE_MODES), setAt: Schema.String }),
);

/** Imperative entry for timers and other outside rhythms: same effect as the user's own pick. */
function setNagiGateMode(mode: NagiGateMode): void {
  writeLocalStorageValue<NagiGateManual | null, unknown>(
    STORAGE_KEY,
    { mode, setAt: new Date().toISOString() },
    null,
    ManualSchema as Schema.Codec<NagiGateManual | null, unknown>,
  );
}

type ScheduleSnapshot = { readonly schedule: NagiGateSchedule; readonly checkedAt: Date } | null;

let snapshot: ScheduleSnapshot = null;
let ticker: number | null = null;
const scheduleListeners = new Set<() => void>();
const SCHEDULE_CHECK_MS = 60_000;

const publish = (next: ScheduleSnapshot) => {
  snapshot = next;
  for (const listener of scheduleListeners) listener();
};

/**
 * Plug in a rhythm source (break timer, bedtime window, calendar). Returns an unregister
 * function. Only one schedule is active; the newest registration wins. While one is set the
 * wall clock is re-read once a minute; nothing ticks without one.
 */
function registerNagiGateSchedule(next: NagiGateSchedule): () => void {
  publish({ schedule: next, checkedAt: new Date() });
  if (ticker === null) {
    ticker = window.setInterval(() => {
      if (snapshot !== null) publish({ schedule: snapshot.schedule, checkedAt: new Date() });
    }, SCHEDULE_CHECK_MS);
  }
  return () => {
    if (snapshot?.schedule !== next) return;
    if (ticker !== null) window.clearInterval(ticker);
    ticker = null;
    publish(null);
  };
}

const subscribeSchedule = (listener: () => void) => {
  scheduleListeners.add(listener);
  return () => scheduleListeners.delete(listener);
};
const readSchedule = () => snapshot;

/** Outside timers and the desktop shell reach the gate through this, without importing React. */
declare global {
  interface Window {
    t3NagiGate?: {
      readonly setMode: typeof setNagiGateMode;
      readonly registerSchedule: typeof registerNagiGateSchedule;
    };
  }
}
if (typeof window !== "undefined") {
  window.t3NagiGate = { setMode: setNagiGateMode, registerSchedule: registerNagiGateSchedule };
}

/** The mode in force now, and a setter for the user's manual pick. */
export function useNagiGateMode(): [NagiGateMode, (mode: NagiGateMode) => void] {
  const [manual] = useLocalStorage<NagiGateManual | null, unknown>(
    STORAGE_KEY,
    null,
    ManualSchema as Schema.Codec<NagiGateManual | null, unknown>,
  );
  const current = useSyncExternalStore(subscribeSchedule, readSchedule, readSchedule);
  const mode = resolveNagiGateMode(manual, current?.schedule(current.checkedAt) ?? null);
  return [mode, setNagiGateMode];
}
