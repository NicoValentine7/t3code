import type { NagiGateState } from "@t3tools/contracts";

export async function getNagiGateState(): Promise<NagiGateState | null> {
  return (await window.desktopBridge?.nagiGate?.getState()) ?? null;
}

export function subscribeNagiGate(listener: (state: NagiGateState | null) => void): () => void {
  const bridge = window.desktopBridge?.nagiGate;
  if (!bridge) return () => {};
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    const current = ++generation;
    clearTimeout(timer);
    try {
      const state = await getNagiGateState();
      if (current !== generation) return;
      listener(state);
      if (state?.until) {
        const remainder = Date.parse(state.until) - Date.now();
        if (remainder > 0) timer = setTimeout(refresh, remainder);
      }
    } catch {
      console.warn("[nagi-gate] Could not refresh local mode");
    }
  };
  const unsubscribe = bridge.onStateChanged(() => void refresh());
  void refresh();
  return () => {
    ++generation;
    clearTimeout(timer);
    unsubscribe();
  };
}
