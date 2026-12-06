import type { NagiGateMode, NagiGateState } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { subscribeNagiGate } from "../../voice/nagiGate";

let state: NagiGateState | null | undefined;
let unsubscribe: (() => void) | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  unsubscribe ??= subscribeNagiGate((next) => {
    state = next;
    for (const notify of listeners) notify();
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  };
};

const read = () => state;
const server = () => undefined;

export function useNagiGateState() {
  return useSyncExternalStore(subscribe, read, server);
}

function setMode(mode: NagiGateMode) {
  void window.desktopBridge?.nagiGate?.setMode(mode).catch(() => {
    console.warn("[nagi-gate] Could not change local mode");
  });
}

export function useNagiGateMode(): [NagiGateMode, (mode: NagiGateMode) => void, boolean] {
  const state = useNagiGateState();
  return [
    state?.mode ?? "active",
    setMode,
    state === undefined && Boolean(window.desktopBridge?.nagiGate),
  ];
}
