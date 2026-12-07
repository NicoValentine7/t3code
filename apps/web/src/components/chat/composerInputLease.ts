import { flushComposerDrafts } from "../../composerDraftStore";

type ComposerLeaseBridge = {
  acquire(): boolean;
  release(): boolean;
};

const IDLE_MS = 30_000;
const NOOP = () => undefined;

export class ComposerInputLease {
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private activeSends = 0;
  private editing = false;
  private composing = false;

  constructor(
    private readonly bridge: () => ComposerLeaseBridge | undefined,
    private readonly flush: () => void,
    private readonly idleMs = IDLE_MS,
  ) {}

  private acquire(): boolean {
    try {
      return this.bridge()?.acquire() ?? true;
    } catch {
      return false;
    }
  }

  touch(): boolean {
    if (!this.bridge()) return true;
    if (!this.editing && this.activeSends === 0 && !this.acquire()) return false;
    this.editing = true;
    this.scheduleIdle();
    return true;
  }

  compositionStart(): boolean {
    if (!this.touch()) return false;
    this.composing = true;
    return true;
  }

  compositionEnd() {
    if (!this.composing) return;
    this.composing = false;
    this.scheduleIdle();
  }

  beginSend(): (() => void) | undefined {
    if (!this.bridge()) return NOOP;
    if (!this.editing && this.activeSends === 0 && !this.acquire()) return undefined;
    this.activeSends += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeSends -= 1;
      this.releaseIfIdle();
    };
  }

  private scheduleIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.composing) return;
      this.editing = false;
      this.releaseIfIdle();
    }, this.idleMs);
  }

  private releaseIfIdle() {
    if (this.editing || this.activeSends > 0) return;
    try {
      this.flush();
      if (this.bridge()?.release() === false) this.scheduleIdle();
    } catch {
      this.scheduleIdle();
    }
  }
}

export const composerInputLease = new ComposerInputLease(
  () =>
    typeof window === "undefined"
      ? undefined
      : (window as Window & { composerInputLease?: ComposerLeaseBridge }).composerInputLease,
  flushComposerDrafts,
);
