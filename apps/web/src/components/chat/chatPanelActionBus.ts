import type { ScopedThreadRef } from "@t3tools/contracts";

export type ChatPanelAction = "diff" | "files" | "preview" | "side-chat";

const EVENT_NAME = "t3code:open-chat-panel";

export function openChatPanel(threadRef: ScopedThreadRef, panel: ChatPanelAction): void {
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { threadRef, panel } }));
}

export function subscribeChatPanelAction(
  listener: (threadRef: ScopedThreadRef, panel: ChatPanelAction) => void,
): () => void {
  const handle = (event: Event) => {
    const { threadRef, panel } = (
      event as CustomEvent<{
        threadRef: ScopedThreadRef;
        panel: ChatPanelAction;
      }>
    ).detail;
    listener(threadRef, panel);
  };
  window.addEventListener(EVENT_NAME, handle);
  return () => window.removeEventListener(EVENT_NAME, handle);
}
