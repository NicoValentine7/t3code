import * as Electron from "electron";

import { WINDOW_MODE_STATE_CHANNEL } from "../ipc/channels.ts";

/** T3 Zen: `companion` is a small always-on-top glass window docked right; `focus` the large frame. */
export type DesktopWindowMode = "companion" | "focus";

// Glass is Electron `vibrancy` (an NSVisualEffectView), not `transparent: true`: transparent
// windows are not resizable and lose the macOS shadow, and Electron does not expose
// NSGlassEffectView. `under-window` is NSVisualEffectMaterialUnderWindowBackground.

export interface DesktopWindowModeState {
  readonly mode: DesktopWindowMode;
  /** True when the native material shows through and the renderer should use glass tokens. */
  readonly glass: boolean;
}

export interface WindowRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const COMPANION_WINDOW_SIZE = { width: 420, height: 600 } as const;
const FOCUS_WINDOW_SIZE = { width: 1160, height: 820 } as const;
export const COMPANION_EDGE_MARGIN = 16;
const GLASS_VIBRANCY = "under-window" as const;
const TRANSPARENT_BACKGROUND = "#00000000";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function fitsWithin(rect: WindowRect, area: WindowRect): boolean {
  return (
    rect.x >= area.x &&
    rect.y >= area.y &&
    rect.x + rect.width <= area.x + area.width &&
    rect.y + rect.height <= area.y + area.height
  );
}

/** Right edge of the work area, vertically centred; reuses the last companion frame when it fits. */
export function resolveCompanionBounds(
  workArea: WindowRect,
  previous: WindowRect | null,
): WindowRect {
  if (previous !== null && fitsWithin(previous, workArea)) return previous;
  const width = Math.min(COMPANION_WINDOW_SIZE.width, workArea.width);
  const height = Math.min(COMPANION_WINDOW_SIZE.height, workArea.height);
  return {
    x: Math.round(workArea.x + workArea.width - width - COMPANION_EDGE_MARGIN),
    y: Math.round(
      clamp(
        workArea.y + (workArea.height - height) / 2,
        workArea.y,
        workArea.y + workArea.height - height,
      ),
    ),
    width,
    height,
  };
}

/** The previous normal frame when it fits on this display, otherwise a centred reading size. */
export function resolveFocusBounds(workArea: WindowRect, previous: WindowRect | null): WindowRect {
  if (previous !== null && fitsWithin(previous, workArea)) return previous;
  const width = Math.min(previous?.width ?? FOCUS_WINDOW_SIZE.width, workArea.width);
  const height = Math.min(previous?.height ?? FOCUS_WINDOW_SIZE.height, workArea.height);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

export function shouldUseGlass(platform: NodeJS.Platform, reduceTransparency: boolean): boolean {
  return platform === "darwin" && !reduceTransparency;
}

export function initialWindowMode(platform: NodeJS.Platform): DesktopWindowMode {
  return platform === "darwin" ? "companion" : "focus";
}

function readReduceTransparency(): boolean {
  try {
    return Electron.nativeTheme.prefersReducedTransparency;
  } catch {
    return false;
  }
}

interface Controller {
  readonly platform: NodeJS.Platform;
  mode: DesktopWindowMode;
  glass: boolean;
  opaqueBackground: string;
  companionBounds: WindowRect | null;
  focusBounds: WindowRect | null;
}

const controllers = new WeakMap<Electron.BrowserWindow, Controller>();

function workAreaFor(window: Electron.BrowserWindow): WindowRect {
  return Electron.screen.getDisplayMatching(window.getBounds()).workArea;
}

function sendState(window: Electron.BrowserWindow, controller: Controller): void {
  if (window.isDestroyed()) return;
  const state: DesktopWindowModeState = { mode: controller.mode, glass: controller.glass };
  window.webContents.send(WINDOW_MODE_STATE_CHANNEL, state);
}

function applyGlass(window: Electron.BrowserWindow, controller: Controller): void {
  if (controller.platform !== "darwin") return;
  if (controller.glass) {
    window.setVibrancy(GLASS_VIBRANCY);
    window.setBackgroundColor(TRANSPARENT_BACKGROUND);
  } else {
    window.setVibrancy(null);
    window.setBackgroundColor(controller.opaqueBackground);
  }
}

function applyLayer(window: Electron.BrowserWindow, controller: Controller): void {
  if (controller.mode === "companion") {
    window.setAlwaysOnTop(true, "floating");
    if (controller.platform === "darwin") {
      // skipTransformProcessType avoids Electron hiding the Dock and window on every toggle.
      window.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
    }
  } else {
    window.setAlwaysOnTop(false);
    if (controller.platform === "darwin") {
      window.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
    }
  }
}

function rememberCurrentBounds(window: Electron.BrowserWindow, controller: Controller): void {
  if (window.isMinimized() || window.isFullScreen() || window.isMaximized()) return;
  const bounds = window.getBounds();
  if (controller.mode === "companion") controller.companionBounds = bounds;
  else controller.focusBounds = bounds;
}

/** Window options for the initial mode; merge into the BrowserWindow constructor options. */
export function constructorOptions(
  platform: NodeJS.Platform,
  mode: DesktopWindowMode,
): Partial<Electron.BrowserWindowConstructorOptions> {
  if (platform !== "darwin") return {};
  const glass = shouldUseGlass(platform, readReduceTransparency());
  return {
    ...(glass
      ? {
          vibrancy: GLASS_VIBRANCY,
          // A companion is usually unfocused; keep the material bright instead of greying it out.
          visualEffectState: "active" as const,
          backgroundColor: TRANSPARENT_BACKGROUND,
        }
      : {}),
    ...(mode === "companion" ? { alwaysOnTop: true } : {}),
  };
}

export function install(
  window: Electron.BrowserWindow,
  options: {
    readonly platform: NodeJS.Platform;
    readonly mode: DesktopWindowMode;
    readonly opaqueBackground: string;
    readonly focusBounds: WindowRect | null;
  },
): void {
  const controller: Controller = {
    platform: options.platform,
    mode: options.mode,
    glass: shouldUseGlass(options.platform, readReduceTransparency()),
    opaqueBackground: options.opaqueBackground,
    companionBounds: null,
    focusBounds: options.focusBounds,
  };
  controllers.set(window, controller);
  applyGlass(window, controller);
  applyLayer(window, controller);
  const remember = () => {
    if (!window.isDestroyed()) rememberCurrentBounds(window, controller);
  };
  window.on("moved", remember);
  window.on("resized", remember);
}

export function getState(window: Electron.BrowserWindow): DesktopWindowModeState {
  const controller = controllers.get(window);
  if (controller === undefined) return { mode: "focus", glass: false };
  return { mode: controller.mode, glass: controller.glass };
}

export function isCompanion(window: Electron.BrowserWindow): boolean {
  return controllers.get(window)?.mode === "companion";
}

function setMode(window: Electron.BrowserWindow, mode: DesktopWindowMode): void {
  const controller = controllers.get(window);
  if (controller === undefined || window.isDestroyed()) return;
  if (window.isFullScreen()) {
    // Resizing a fullscreen window is ignored; finish leaving fullscreen first.
    window.once("leave-full-screen", () => setMode(window, mode));
    window.setFullScreen(false);
    return;
  }
  if (window.isMaximized()) window.unmaximize();
  if (controller.mode === mode) return;
  rememberCurrentBounds(window, controller);
  controller.mode = mode;
  const workArea = workAreaFor(window);
  const bounds =
    mode === "companion"
      ? resolveCompanionBounds(workArea, controller.companionBounds)
      : resolveFocusBounds(workArea, controller.focusBounds);
  applyLayer(window, controller);
  // The animate flag is macOS-only and gives the native frame transition.
  window.setBounds(bounds, true);
  sendState(window, controller);
}

export function toggle(window: Electron.BrowserWindow): void {
  const controller = controllers.get(window);
  if (controller === undefined) return;
  setMode(window, controller.mode === "companion" ? "focus" : "companion");
}

/** Re-evaluates glass after theme or "Reduce transparency" changes. */
export function syncAppearance(window: Electron.BrowserWindow, opaqueBackground: string): boolean {
  const controller = controllers.get(window);
  if (controller === undefined) return false;
  controller.opaqueBackground = opaqueBackground;
  const glass = shouldUseGlass(controller.platform, readReduceTransparency());
  const changed = glass !== controller.glass;
  controller.glass = glass;
  applyGlass(window, controller);
  if (changed) sendState(window, controller);
  return true;
}
