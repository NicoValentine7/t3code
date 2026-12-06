import type { DesktopBridge, DesktopWindowModeState } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

type WindowModeBridge = Pick<
  DesktopBridge,
  "getWindowModeState" | "onWindowModeStateChange" | "toggleWindowMode"
>;

const FALLBACK_STATE: DesktopWindowModeState = { mode: "focus", glass: false };

function bridge(): WindowModeBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = window.desktopBridge;
  return typeof candidate?.getWindowModeState === "function" ? candidate : null;
}

let snapshot: DesktopWindowModeState | null = null;
const listeners = new Set<() => void>();
let unsubscribeBridge: (() => void) | null = null;

/** Mirrors the window mode onto <html> so CSS can switch glass tokens without React. */
export function applyWindowModeAttributes(
  root: HTMLElement,
  state: DesktopWindowModeState | null,
): void {
  if (state === null) {
    delete root.dataset.windowMode;
    delete root.dataset.windowGlass;
    return;
  }
  root.dataset.windowMode = state.mode;
  root.dataset.windowGlass = state.glass ? "true" : "false";
}

function readSnapshot(): DesktopWindowModeState {
  if (snapshot === null) snapshot = bridge()?.getWindowModeState?.() ?? FALLBACK_STATE;
  return snapshot;
}

function update(state: DesktopWindowModeState): void {
  snapshot = state;
  applyWindowModeAttributes(document.documentElement, state);
  for (const listener of listeners) listener();
}

/** Call once at startup in the desktop shell; a no-op in browsers and older shells. */
export function installDesktopWindowMode(): (() => void) | undefined {
  const desktop = bridge();
  if (desktop === null || unsubscribeBridge !== null) return undefined;
  update(readSnapshot());
  unsubscribeBridge = desktop.onWindowModeStateChange?.(update) ?? (() => {});
  return () => {
    unsubscribeBridge?.();
    unsubscribeBridge = null;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Null outside a desktop shell that supports window modes. */
export function useDesktopWindowMode(): DesktopWindowModeState | null {
  const supported = bridge() !== null;
  const state = useSyncExternalStore(subscribe, readSnapshot, () => FALLBACK_STATE);
  return supported ? state : null;
}

export function toggleDesktopWindowMode(): void {
  void bridge()?.toggleWindowMode?.();
}
