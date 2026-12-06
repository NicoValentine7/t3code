import { describe, expect, it } from "vite-plus/test";

import { applyWindowModeAttributes } from "./desktopWindowMode";

function fakeRoot() {
  return { dataset: {} as Record<string, string | undefined> } as unknown as HTMLElement;
}

describe("applyWindowModeAttributes", () => {
  it("exposes the mode and glass state for CSS", () => {
    const root = fakeRoot();
    applyWindowModeAttributes(root, { mode: "companion", glass: true });
    expect(root.dataset).toMatchObject({ windowMode: "companion", windowGlass: "true" });
    applyWindowModeAttributes(root, { mode: "focus", glass: false });
    expect(root.dataset).toMatchObject({ windowMode: "focus", windowGlass: "false" });
  });

  it("clears the attributes when the shell has no window modes", () => {
    const root = fakeRoot();
    applyWindowModeAttributes(root, { mode: "companion", glass: true });
    applyWindowModeAttributes(root, null);
    expect(root.dataset.windowMode).toBeUndefined();
    expect(root.dataset.windowGlass).toBeUndefined();
  });
});
