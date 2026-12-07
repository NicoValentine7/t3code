// @effect-diagnostics nodeBuiltinImport:off -- Synchronous IPC admits editing only once the native FD is held.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import * as Effect from "effect/Effect";
import { webContents } from "electron";

import { DesktopIpc } from "../ipc/DesktopIpc.ts";
import { ACQUIRE_COMPOSER_INPUT_LEASE, RELEASE_COMPOSER_INPUT_LEASE } from "./channels.ts";

const requireNative = NodeModule.createRequire(import.meta.url);
const nativePath = NodePath.join(NodeProcess.resourcesPath ?? "", "input_lease.node");
const managed =
  NodeProcess.platform === "darwin" &&
  NodeProcess.resourcesPath !== undefined &&
  NodeFS.existsSync(nativePath);
const inputState = NodePath.join(NodeOS.homedir(), ".local", "state", "input-lease");

function acquireNativeLease(): number {
  try {
    NodeFS.mkdirSync(inputState, { recursive: true, mode: 0o700 });
    const native = requireNative(nativePath) as { acquire: (state: string) => number };
    return native.acquire(inputState);
  } catch {
    return -1;
  }
}

export function acknowledgeGuardianLaunch() {
  if (!managed) return true;
  const launchId = NodeProcess.argv
    .find((arg) => arg.startsWith("--guardian-launch-id="))
    ?.slice("--guardian-launch-id=".length);
  const readyPath = NodeProcess.env.GUARDIAN_READY_PATH;
  if (!launchId || !readyPath || NodePath.basename(readyPath) !== launchId + ".ready") return true;
  try {
    NodeFS.writeFileSync(readyPath, String(NodeProcess.pid) + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export const installComposerInputLease = Effect.fn("desktop.installComposerInputLease")(
  function* () {
    const ipc = yield* DesktopIpc;
    const leases = new Map<number, () => void>();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const release of leases.values()) release();
      }),
    );
    yield* ipc.handleSync({
      channel: ACQUIRE_COMPOSER_INPUT_LEASE,
      handler: Effect.fn("desktop.acquireComposerInputLease")(function* (event) {
        if (!managed) return true;
        if (!event) return false;
        const id = event.sender.id;
        if (leases.has(id)) return true;
        const sender = webContents.fromId(id);
        if (!sender || sender.isDestroyed()) return false;
        const fd = yield* Effect.sync(acquireNativeLease);
        if (fd < 0) {
          if (fd !== -3) {
            yield* Effect.logWarning("Composer input lease unavailable", { status: -fd });
          }
          return false;
        }
        const release = () => {
          leases.delete(id);
          sender.removeListener("destroyed", release);
          sender.removeListener("render-process-gone", release);
          sender.removeListener("did-navigate", release);
          NodeFS.closeSync(fd);
        };
        leases.set(id, release);
        sender.once("destroyed", release);
        sender.once("render-process-gone", release);
        sender.once("did-navigate", release);
        return true;
      }),
    });
    yield* ipc.handleSync({
      channel: RELEASE_COMPOSER_INPUT_LEASE,
      handler: (event) =>
        Effect.sync(() => {
          if (event) leases.get(event.sender.id)?.();
          return true;
        }),
    });
  },
);
