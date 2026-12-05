import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type PointerEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { requestWorkspaceFocus, workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  type ThreadRightPanelState,
  type ThreadSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import SideThreadPane, { SideChatRunningDot } from "./SideThreadPane";

interface Point {
  readonly x: number;
  readonly y: number;
}

function SideChatPill(props: {
  readonly parentRef: ScopedThreadRef;
  readonly surface: ThreadSurface;
}) {
  const gt = useGT();
  const { parentRef, surface } = props;
  const thread = useQuietThreadShell(scopeThreadRef(parentRef.environmentId, surface.threadId));
  return (
    <Button
      variant="secondary"
      size="sm-pill"
      aria-expanded={false}
      onClick={() => {
        useRightPanelStore.getState().openFloatingSideChat(parentRef, surface.threadId);
        requestWorkspaceFocus({
          area: "side-chat",
          selector: '[data-workspace-area="composer"] [contenteditable="true"]',
        });
      }}
    >
      <SideChatRunningDot running={thread !== null && threadRuntimeIsActive(thread.runtime)} />
      <span className="max-w-44 truncate">{thread?.title ?? gt`Side chat`}</span>
    </Button>
  );
}

export function FloatingSideChats(props: {
  readonly parentRef: ScopedThreadRef;
  readonly state: NonNullable<ThreadRightPanelState["floatingSideChats"]>;
  readonly parentPanel: SideChatParentPanel;
  readonly onClose: (surface: ThreadSurface) => void;
  readonly onPromote: ((surface: ThreadSurface) => void) | undefined;
}) {
  const gt = useGT();
  const [position, setPosition] = useState<Point | null>(null);
  const drag = useRef<{ pointerId: number; offset: Point } | null>(null);
  const { parentRef, state } = props;
  const expanded = state.surfaces.find((surface) => surface.id === state.expandedId);
  const minimized = state.surfaces.filter((surface) => surface.id !== state.expandedId);

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !(event.target instanceof Element) ||
      !event.target.closest("[data-side-chat-drag-handle]")
    )
      return;
    const { left, top } = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      offset: { x: event.clientX - left, y: event.clientY - top },
    };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    setPosition({
      x: event.clientX - current.offset.x,
      y: event.clientY - current.offset.y,
    });
  };

  return createPortal(
    <>
      {expanded && (
        <div
          data-side-chat-pip
          {...workspaceAreaProps("side-chat", 65, gt`Side chat`)}
          className="fixed z-40 [-webkit-app-region:no-drag] h-(--side-chat-height) w-(--side-chat-width) overflow-hidden rounded-xl border border-border bg-background shadow-xl [--side-chat-width:min(400px,calc(100dvw_-_16px))] [--side-chat-height:min(520px,calc(100dvh_-_64px))]"
          style={{
            left: position
              ? `clamp(8px, ${position.x}px, calc(100dvw - var(--side-chat-width) - 8px))`
              : "calc(100dvw - var(--side-chat-width) - 8px)",
            top: position
              ? `clamp(8px, ${position.y}px, calc(100dvh - var(--side-chat-height) - 8px))`
              : "calc(100dvh - var(--side-chat-height) - 56px)",
          }}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onLostPointerCapture={(event) => {
            if (drag.current?.pointerId === event.pointerId) drag.current = null;
          }}
        >
          <SideThreadPane
            key={expanded.id}
            parentRef={parentRef}
            surface={expanded}
            parentPanel={props.parentPanel}
            onClose={() => props.onClose(expanded)}
            onMinimize={() => useRightPanelStore.getState().minimizeFloatingSideChat(parentRef)}
            onPromote={props.onPromote && (() => props.onPromote?.(expanded))}
          />
        </div>
      )}
      {minimized.length > 0 && (
        <div className="fixed right-2 bottom-2 z-40 flex max-w-[calc(100dvw_-_16px)] gap-1.5 overflow-x-auto">
          {minimized.map((surface) => (
            <SideChatPill key={surface.id} parentRef={parentRef} surface={surface} />
          ))}
        </div>
      )}
    </>,
    document.body,
  );
}
