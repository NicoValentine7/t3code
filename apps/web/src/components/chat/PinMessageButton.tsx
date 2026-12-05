import { useGT } from "gt-react";
import { PinIcon, PinOffIcon } from "lucide-react";

import { usePinnedMessageStore } from "~/pinnedMessageStore";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function PinMessageButton({
  threadKey,
  messageId,
  text,
}: {
  threadKey: string | null;
  messageId: string;
  text: string;
}) {
  const gt = useGT();
  const pinned = usePinnedMessageStore((state) =>
    threadKey === null
      ? false
      : (state.byThreadKey[threadKey] ?? []).some((pin) => pin.messageId === messageId),
  );
  const toggle = usePinnedMessageStore((state) => state.toggle);
  if (threadKey === null || text.trim().length === 0) return null;
  const label = pinned ? gt`Unpin message` : gt`Pin message`;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label={label}
          aria-pressed={pinned}
          onClick={() => toggle(threadKey, messageId, text)}
        />
      }
      label={<p>{label}</p>}
    >
      {pinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}
