import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

describe("new thread commands", () => {
  it("registers no new-thread shortcuts, since thread creation has no UI entry point", () => {
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = register.mock.calls[0]![0];

    expect(commands).not.toHaveProperty("chat.new");
    expect(commands).not.toHaveProperty("chat.newLocal");
    expect(commands).not.toHaveProperty("chat.newWithoutProject");
  });
});
