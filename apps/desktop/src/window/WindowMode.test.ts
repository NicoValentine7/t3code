import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type * as Electron from "electron";

const electronMock = vi.hoisted(() => ({
  nativeTheme: { prefersReducedTransparency: false },
  screen: {
    getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1512, height: 920 } }),
  },
}));

vi.mock("electron", () => electronMock);

import { WINDOW_MODE_STATE_CHANNEL } from "../ipc/channels.ts";
import * as WindowMode from "./WindowMode.ts";

const WORK_AREA = { x: 0, y: 25, width: 1512, height: 920 };

function makeFakeWindow() {
  let bounds = { x: 100, y: 100, width: 420, height: 600 };
  const calls: Array<[string, ...unknown[]]> = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const window = {
    calls,
    isDestroyed: () => false,
    isMinimized: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    getBounds: () => bounds,
    setBounds: (next: typeof bounds, animate?: boolean) => {
      calls.push(["setBounds", next, animate]);
      bounds = next;
    },
    setAlwaysOnTop: record("setAlwaysOnTop"),
    setVisibleOnAllWorkspaces: record("setVisibleOnAllWorkspaces"),
    setVibrancy: record("setVibrancy"),
    setBackgroundColor: record("setBackgroundColor"),
    on: () => window,
    once: () => window,
    webContents: { send: record("send") },
  };
  return window;
}

const asBrowserWindow = (window: ReturnType<typeof makeFakeWindow>) =>
  window as unknown as Electron.BrowserWindow;

describe("resolveCompanionBounds", () => {
  it("docks a 420x600 window to the right edge, vertically centred", () => {
    expect(WindowMode.resolveCompanionBounds(WORK_AREA, null)).toEqual({
      x: 1512 - 420 - WindowMode.COMPANION_EDGE_MARGIN,
      y: 25 + 160,
      width: 420,
      height: 600,
    });
  });

  it("reuses the previous companion frame when it still fits", () => {
    const previous = { x: 40, y: 60, width: 430, height: 610 };
    expect(WindowMode.resolveCompanionBounds(WORK_AREA, previous)).toBe(previous);
  });

  it("shrinks to small displays", () => {
    const small = { x: 0, y: 0, width: 400, height: 500 };
    const bounds = WindowMode.resolveCompanionBounds(small, null);
    expect(bounds.width).toBe(400);
    expect(bounds.height).toBe(500);
    expect(bounds.y).toBe(0);
  });
});

describe("resolveFocusBounds", () => {
  it("centres the reading size without a previous frame", () => {
    expect(WindowMode.resolveFocusBounds(WORK_AREA, null)).toEqual({
      x: Math.round((1512 - 1160) / 2),
      y: Math.round(25 + (920 - 820) / 2),
      width: 1160,
      height: 820,
    });
  });

  it("restores the previous normal frame", () => {
    const previous = { x: 10, y: 40, width: 1200, height: 800 };
    expect(WindowMode.resolveFocusBounds(WORK_AREA, previous)).toBe(previous);
  });
});

describe("glass", () => {
  it("is macOS-only and respects Reduce transparency", () => {
    expect(WindowMode.shouldUseGlass("darwin", false)).toBe(true);
    expect(WindowMode.shouldUseGlass("darwin", true)).toBe(false);
    expect(WindowMode.shouldUseGlass("win32", false)).toBe(false);
  });

  it("starts macOS windows as the companion and others unchanged", () => {
    expect(WindowMode.initialWindowMode("darwin")).toBe("companion");
    expect(WindowMode.initialWindowMode("linux")).toBe("focus");
    expect(WindowMode.constructorOptions("linux", "focus")).toEqual({});
    expect(WindowMode.constructorOptions("darwin", "companion")).toMatchObject({
      vibrancy: "under-window",
      visualEffectState: "active",
      alwaysOnTop: true,
    });
  });
});

describe("toggle", () => {
  beforeEach(() => {
    electronMock.nativeTheme.prefersReducedTransparency = false;
  });

  it("floats the companion and releases always-on-top in focus, then returns", () => {
    const fake = makeFakeWindow();
    const window = asBrowserWindow(fake);
    WindowMode.install(window, {
      platform: "darwin",
      mode: "companion",
      opaqueBackground: "#ffffff",
      focusBounds: { x: 20, y: 40, width: 1200, height: 800 },
    });
    expect(fake.calls).toContainEqual(["setAlwaysOnTop", true, "floating"]);
    expect(fake.calls).toContainEqual(["setVibrancy", "under-window"]);
    expect(WindowMode.getState(window)).toEqual({ mode: "companion", glass: true });

    WindowMode.toggle(window);
    expect(WindowMode.getState(window).mode).toBe("focus");
    expect(WindowMode.isCompanion(window)).toBe(false);
    expect(fake.calls).toContainEqual(["setAlwaysOnTop", false]);
    expect(fake.calls).toContainEqual([
      "setBounds",
      { x: 20, y: 40, width: 1200, height: 800 },
      true,
    ]);
    expect(fake.calls).toContainEqual([
      "send",
      WINDOW_MODE_STATE_CHANNEL,
      { mode: "focus", glass: true },
    ]);

    WindowMode.toggle(window);
    expect(WindowMode.getState(window).mode).toBe("companion");
    expect(fake.calls.at(-2)).toEqual([
      "setBounds",
      { x: 100, y: 100, width: 420, height: 600 },
      true,
    ]);
  });

  it("drops vibrancy for an opaque backing when transparency is reduced", () => {
    const fake = makeFakeWindow();
    const window = asBrowserWindow(fake);
    WindowMode.install(window, {
      platform: "darwin",
      mode: "companion",
      opaqueBackground: "#ffffff",
      focusBounds: null,
    });
    electronMock.nativeTheme.prefersReducedTransparency = true;
    expect(WindowMode.syncAppearance(window, "#000000")).toBe(true);
    expect(fake.calls).toContainEqual(["setVibrancy", null]);
    expect(fake.calls).toContainEqual(["setBackgroundColor", "#000000"]);
    expect(WindowMode.getState(window)).toEqual({ mode: "companion", glass: false });
  });
});
