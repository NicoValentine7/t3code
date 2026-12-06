import { create } from "zustand";

/**
 * T3 Zen keeps manual controls (the typed composer, model picker, queue editor) off the screen.
 * Prompts arrive by voice and through agent tools, so the composer only returns when a decision
 * needs it or when `⌘⌥K` asks for it as an escape hatch. The code stays in place so upstream
 * merges stay clean.
 */
interface ZenSlimState {
  readonly composerRevealed: boolean;
  readonly toggleComposerRevealed: () => void;
  readonly setComposerRevealed: (revealed: boolean) => void;
}

export const useZenSlimStore = create<ZenSlimState>((set) => ({
  composerRevealed: false,
  toggleComposerRevealed: () => set((state) => ({ composerRevealed: !state.composerRevealed })),
  setComposerRevealed: (revealed) => set({ composerRevealed: revealed }),
}));

/** `⌘⌥K` on macOS, `Ctrl+Alt+K` elsewhere; `⌘⇧K` already copies the PR number. */
export function isZenComposerRevealShortcut(event: KeyboardEvent): boolean {
  const mod = event.metaKey || event.ctrlKey;
  return mod && event.altKey && !event.shiftKey && event.code === "KeyK";
}

/** Whether the typed composer is on screen in T3 Zen. */
export function zenComposerVisible(input: {
  readonly revealed: boolean;
  /** An approval or question waits on the user; its answer controls live in the composer. */
  readonly awaitingDecision: boolean;
  /** A brand-new draft has no other way to start. */
  readonly draftHero: boolean;
  /** Editing a queued message happens inside the composer. */
  readonly editingQueuedRun: boolean;
}): boolean {
  return input.revealed || input.awaitingDecision || input.draftHero || input.editingQueuedRun;
}
