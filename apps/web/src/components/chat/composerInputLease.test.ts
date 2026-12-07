import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ComposerInputLease } from "./composerInputLease";

describe("composer input lease", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function fixture() {
    const bridge = { acquire: vi.fn(() => true), release: vi.fn(() => true) };
    const flush = vi.fn();
    return { bridge, flush, lease: new ComposerInputLease(() => bridge, flush, 100) };
  }

  it("flushes after idle and reacquires before editing again", () => {
    const { bridge, flush, lease } = fixture();
    expect(lease.touch()).toBe(true);
    vi.advanceTimersByTime(90);
    expect(lease.touch()).toBe(true);
    vi.advanceTimersByTime(90);
    expect(bridge.acquire).toHaveBeenCalledTimes(1);
    expect(bridge.release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10);
    expect(flush).toHaveBeenCalledOnce();
    expect(bridge.release).toHaveBeenCalledOnce();
    expect(lease.touch()).toBe(true);
    expect(bridge.acquire).toHaveBeenCalledTimes(2);
  });

  it("keeps the lease until concurrent send attempts settle after the editor goes idle", () => {
    const { bridge, lease } = fixture();
    lease.touch();
    const releaseFirst = lease.beginSend();
    const releaseSecond = lease.beginSend();
    vi.advanceTimersByTime(200);
    releaseFirst?.();
    expect(bridge.release).not.toHaveBeenCalled();
    releaseSecond?.();
    expect(bridge.release).toHaveBeenCalledOnce();
  });

  it("holds through IME composition and a failed flush", () => {
    const { bridge, flush, lease } = fixture();
    expect(lease.compositionStart()).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(bridge.release).not.toHaveBeenCalled();
    flush.mockImplementationOnce(() => {
      throw new Error("storage unavailable");
    });
    lease.compositionEnd();
    vi.advanceTimersByTime(100);
    expect(flush).toHaveBeenCalledOnce();
    expect(bridge.release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(bridge.release).toHaveBeenCalledOnce();
  });

  it("denies editing and sending while an update holds the lease", () => {
    const { bridge, flush, lease } = fixture();
    bridge.acquire.mockReturnValue(false);
    expect(lease.touch()).toBe(false);
    expect(lease.beginSend()).toBeUndefined();
    vi.advanceTimersByTime(1000);
    expect(flush).not.toHaveBeenCalled();
    expect(bridge.release).not.toHaveBeenCalled();
  });

  it("has no disk or IPC obligations in a browser", () => {
    const flush = vi.fn();
    const lease = new ComposerInputLease(() => undefined, flush);
    expect(lease.touch()).toBe(true);
    lease.beginSend()?.();
    vi.runAllTimers();
    expect(flush).not.toHaveBeenCalled();
  });
});
