import { useGT } from "gt-react";
import { PinIcon, XIcon } from "lucide-react";

import {
  pinnedMessageLabel,
  selectPinnedMessages,
  usePinnedMessageStore,
} from "~/pinnedMessageStore";
import ChatMarkdown from "../ChatMarkdown";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** One row of pinned-message pills above the composer; renders nothing without pins. */
export function PinnedMessageChips({
  threadKey,
  cwd,
}: {
  threadKey: string | null;
  cwd: string | undefined;
}) {
  const gt = useGT();
  const pins = usePinnedMessageStore((state) => selectPinnedMessages(state, threadKey));
  const unpin = usePinnedMessageStore((state) => state.unpin);
  if (threadKey === null || pins.length === 0) return null;

  return (
    <div
      className="flex min-w-0 items-center gap-1 overflow-x-auto px-1 pb-1"
      data-pinned-message-chips=""
    >
      {pins.map((pin) => (
        <div
          key={pin.messageId}
          className="flex shrink-0 items-center rounded-full bg-muted text-muted-foreground text-xs"
        >
          <Popover>
            <PopoverTrigger
              aria-label={gt`Show pinned message`}
              render={
                <button
                  type="button"
                  className="flex max-w-48 items-center gap-1 py-0.5 pr-1 pl-2 hover:text-foreground"
                />
              }
            >
              <PinIcon aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">{pinnedMessageLabel(pin.text)}</span>
            </PopoverTrigger>
            <PopoverPopup side="top" align="start" width="lg" padding="compact">
              <div className="max-h-[60vh] overflow-y-auto text-sm">
                <ChatMarkdown text={pin.text} cwd={cwd} />
              </div>
            </PopoverPopup>
          </Popover>
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`Unpin message`}
                className="rounded-full py-0.5 pr-1.5 pl-0.5 hover:text-foreground"
                onClick={() => unpin(threadKey, pin.messageId)}
              />
            }
            label={<p>{gt`Unpin message`}</p>}
          >
            <XIcon aria-hidden="true" className="size-3" />
          </SharedTooltipTrigger>
        </div>
      ))}
    </div>
  );
}
