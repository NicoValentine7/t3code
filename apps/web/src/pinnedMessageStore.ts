import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export interface PinnedMessage {
  readonly messageId: string;
  /** Snapshot of the text when pinned, so the pin survives the row scrolling out of view. */
  readonly text: string;
  readonly pinnedAt: string;
}

interface PinnedMessageStoreState {
  readonly byThreadKey: Readonly<Record<string, ReadonlyArray<PinnedMessage>>>;
  readonly toggle: (threadKey: string, messageId: string, text: string) => void;
  readonly unpin: (threadKey: string, messageId: string) => void;
}

const EMPTY: ReadonlyArray<PinnedMessage> = [];

export function selectPinnedMessages(
  state: Pick<PinnedMessageStoreState, "byThreadKey">,
  threadKey: string | null,
): ReadonlyArray<PinnedMessage> {
  return threadKey === null ? EMPTY : (state.byThreadKey[threadKey] ?? EMPTY);
}

function withPins(
  byThreadKey: PinnedMessageStoreState["byThreadKey"],
  threadKey: string,
  pins: ReadonlyArray<PinnedMessage>,
): PinnedMessageStoreState["byThreadKey"] {
  if (pins.length > 0) return { ...byThreadKey, [threadKey]: pins };
  const { [threadKey]: _removed, ...rest } = byThreadKey;
  return rest;
}

/** A pin's short label: its first heading or first non-empty line, trimmed. */
export function pinnedMessageLabel(text: string, maxLength = 24): string {
  const line =
    text
      .split("\n")
      .map((value) => value.replace(/^[#>*\-\s`]+/, "").trim())
      .find((value) => value.length > 0) ?? "";
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

export const usePinnedMessageStore = create<PinnedMessageStoreState>()(
  persist(
    (set) => ({
      byThreadKey: {},
      toggle: (threadKey, messageId, text) =>
        set((state) => {
          const pins = selectPinnedMessages(state, threadKey);
          const next = pins.some((pin) => pin.messageId === messageId)
            ? pins.filter((pin) => pin.messageId !== messageId)
            : [...pins, { messageId, text, pinnedAt: new Date().toISOString() }];
          return { byThreadKey: withPins(state.byThreadKey, threadKey, next) };
        }),
      unpin: (threadKey, messageId) =>
        set((state) => ({
          byThreadKey: withPins(
            state.byThreadKey,
            threadKey,
            selectPinnedMessages(state, threadKey).filter((pin) => pin.messageId !== messageId),
          ),
        })),
    }),
    {
      name: "t3code:pinned-messages:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: (state) => ({ byThreadKey: state.byThreadKey }),
    },
  ),
);
