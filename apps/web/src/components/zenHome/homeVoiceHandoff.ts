import type { DraftId } from "../../composerDraftStore";

// A transcript spoken on Home waits here until the new draft's chat view can send it.
const pending = new Map<DraftId, string>();
const listeners = new Set<() => void>();

const SEND_TRIES = 30;
const SEND_RETRY_MS = 100;
const LISTEN_MS = 5000;

export function queueHomeVoiceSend(draftId: DraftId, text: string): void {
  pending.set(draftId, text);
  for (const listener of listeners) listener();
}

function take(draftId: DraftId): string | null {
  const text = pending.get(draftId) ?? null;
  pending.delete(draftId);
  return text;
}

/**
 * Sends the transcript Home queued for this draft. Navigation can mount the draft before
 * Home queues its text, and the composer can mount after the view, so both are waited on.
 * `send` resolves false while the composer is not ready yet. Returns a cleanup.
 */
export function claimHomeVoiceSend(
  draftId: DraftId,
  send: (text: string) => Promise<boolean>,
): () => void {
  const state = { cancelled: false, tries: 0 };
  const attempt = (text: string) => {
    if (state.cancelled) return;
    void send(text).then((sent) => {
      state.tries += 1;
      if (sent || state.cancelled || state.tries >= SEND_TRIES) return;
      window.setTimeout(() => attempt(text), SEND_RETRY_MS);
    });
  };
  const claim = () => {
    const text = take(draftId);
    if (text === null) return false;
    attempt(text);
    return true;
  };
  if (claim()) {
    return () => {
      state.cancelled = true;
    };
  }
  const listener = () => {
    if (claim()) listeners.delete(listener);
  };
  listeners.add(listener);
  const giveUp = window.setTimeout(() => listeners.delete(listener), LISTEN_MS);
  return () => {
    state.cancelled = true;
    listeners.delete(listener);
    window.clearTimeout(giveUp);
  };
}
