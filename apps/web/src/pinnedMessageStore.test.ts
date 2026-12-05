import { describe, expect, it } from "vite-plus/test";

import {
  pinnedMessageLabel,
  selectPinnedMessages,
  usePinnedMessageStore,
} from "./pinnedMessageStore";

describe("pinnedMessageStore", () => {
  it("toggles a pin on and off per thread", () => {
    const { toggle } = usePinnedMessageStore.getState();
    toggle("env:thread", "m1", "## Result\nbody");
    expect(selectPinnedMessages(usePinnedMessageStore.getState(), "env:thread")).toHaveLength(1);
    expect(selectPinnedMessages(usePinnedMessageStore.getState(), "env:other")).toHaveLength(0);
    toggle("env:thread", "m1", "## Result\nbody");
    expect(usePinnedMessageStore.getState().byThreadKey).toEqual({});
  });

  it("labels a pin by its first meaningful line", () => {
    expect(pinnedMessageLabel("\n## Findings here\nmore")).toBe("Findings here");
    expect(pinnedMessageLabel("a".repeat(40), 10)).toBe(`${"a".repeat(9)}…`);
  });
});
