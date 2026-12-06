import type { NagiGateState } from "@t3tools/contracts";

export async function getNagiGateState(): Promise<NagiGateState | null> {
  return (await window.desktopBridge?.nagiGate?.getState()) ?? null;
}

export function subscribeNagiGate(listener: (state: NagiGateState | null) => void): () => void {
  if (!window.desktopBridge?.nagiGate) return () => {};
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    try {
      const state = await getNagiGateState();
      if (!stopped) listener(state);
    } catch {
      console.warn("[nagi-gate] Could not refresh local mode");
    } finally {
      if (!stopped) timer = setTimeout(refresh, 1000);
    }
  };
  void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
