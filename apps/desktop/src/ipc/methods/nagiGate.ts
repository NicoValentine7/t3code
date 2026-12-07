import * as DateTime from "effect/DateTime";
import {
  NagiGateModeSchema,
  NagiGateStateSchema,
  type NagiGateMode,
  type NagiGateState,
} from "@t3tools/contracts";
import * as Electron from "electron";
import * as Stream from "effect/Stream";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import {
  NAGI_GATE_CHANGED_CHANNEL,
  NAGI_GATE_MODE_CHANNEL,
  NAGI_GATE_STATE_CHANNEL,
  NAGI_GATE_VOICE_CHANNEL,
} from "../channels.ts";
import { DesktopIpc, makeIpcMethod } from "../DesktopIpc.ts";

class NagiGateDecodeError extends Schema.TaggedError<NagiGateDecodeError>()(
  "NagiGateDecodeError",
  {},
) {}

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(NagiGateStateSchema));
const OverrideJson = Schema.fromJsonString(
  Schema.Struct({ mode: NagiGateModeSchema, until: Schema.optional(Schema.String) }),
);
const decodeOverride = Schema.decodeUnknownSync(OverrideJson);
const encodeOverride = Schema.encodeEffect(OverrideJson);

export const readNagiGateState = Effect.fn("desktop.nagiGate.readState")(function* (
  directory: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const now = yield* Clock.currentTimeMillis;
  const read = <T>(name: string, decode: (input: string) => T) =>
    fs.readFileString(path.join(directory, name)).pipe(
      Effect.flatMap((text) =>
        Effect.try({
          try: () => decode(text),
          catch: () => new NagiGateDecodeError(),
        }),
      ),
      Effect.catchIf(
        (error) => "reason" in error && error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  const [published, manual] = yield* Effect.all([
    read("nagi-gate-state.json", decodeState),
    read("nagi-gate-override.json", decodeOverride),
  ]);
  const live = <T extends { readonly until?: string | undefined }>(record: T | null): record is T =>
    record !== null && (record.until === undefined || Date.parse(record.until) > now);
  if (!live(manual)) {
    return live(published) && published.source !== "manual" ? published : null;
  }
  const briefing = manual.mode === "briefing";
  return {
    version: 1,
    source: "manual",
    mode: manual.mode,
    ...("until" in manual ? { until: manual.until } : {}),
    calendarAccess: published?.calendarAccess ?? "unavailable",
    changes: briefing ? (published?.changes ?? []) : [],
    ...(briefing && published?.meeting ? { meeting: published.meeting } : {}),
  } satisfies NagiGateState;
});

const directory = Effect.map(
  DesktopEnvironment.DesktopEnvironment,
  (environment) => process.env.NAGI_GATE_DIR || environment.stateDir,
);

const getNagiGateState = makeIpcMethod({
  channel: NAGI_GATE_STATE_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(NagiGateStateSchema),
  handler: Effect.fn("desktop.ipc.nagiGate.getState")(function* () {
    const root = yield* directory;
    return yield* readNagiGateState(root);
  }),
});

const queueNagiGateVoice = makeIpcMethod({
  channel: NAGI_GATE_VOICE_CHANNEL,
  payload: Schema.Struct({
    text: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(48_000)),
    recordedDuringRest: Schema.Boolean,
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.nagiGate.queueVoice")(function* ({ text, recordedDuringRest }) {
    const root = yield* directory;
    if (!recordedDuringRest && (yield* readNagiGateState(root))?.mode !== "write_only")
      return false;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const inbox = path.join(root, "nagi-gate-inbox");
    yield* fs.makeDirectory(inbox, { recursive: true, mode: 0o700 });
    const random = yield* SecureRandom.SecureRandom;
    const id = yield* random.uuidV4();
    const temporary = path.join(inbox, `${id}.tmp`);
    yield* fs.writeFileString(temporary, text, { mode: 0o600, flag: "wx" });
    yield* fs
      .rename(temporary, path.join(inbox, `${id}.txt`))
      .pipe(Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)));
    return true;
  }),
});

export const writeNagiGateMode = Effect.fn("desktop.nagiGate.writeMode")(function* (
  root: string,
  mode: NagiGateMode,
) {
  const current = yield* readNagiGateState(root);
  if (current?.mode === "write_only" && mode !== "active") return;
  const now = yield* Clock.currentTimeMillis;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4();
  const temporary = path.join(root, `nagi-gate-${id}.tmp`);
  const restRelief =
    mode === "active" &&
    current?.mode === "write_only" &&
    current.until !== undefined &&
    Date.parse(current.until) > now
      ? current.until
      : undefined;
  const until =
    mode === "active"
      ? restRelief
      : DateTime.formatIso(
          DateTime.makeUnsafe(now + (mode === "briefing" ? 20 : 30) * 60_000),
        ).replace(/\.\d{3}Z$/, "Z");
  const encoded = yield* encodeOverride({ mode, until });
  yield* fs.writeFileString(temporary, encoded, {
    mode: 0o600,
    flag: "wx",
  });
  yield* fs
    .rename(temporary, path.join(root, "nagi-gate-override.json"))
    .pipe(Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)));
});

const makeSetMode = (lock: Semaphore.Semaphore) =>
  makeIpcMethod({
    channel: NAGI_GATE_MODE_CHANNEL,
    payload: NagiGateModeSchema,
    result: Schema.Void,
    handler: Effect.fn("desktop.ipc.nagiGate.setMode")(function* (mode) {
      const root = yield* directory;
      yield* writeNagiGateMode(root, mode);
    }, lock.withPermits(1)),
  });

export const installNagiGate = Effect.fn("desktop.ipc.installNagiGate")(function* () {
  const ipc = yield* DesktopIpc;
  yield* ipc.handle(getNagiGateState);
  yield* ipc.handle(queueNagiGateVoice);
  const lock = yield* Semaphore.make(1);
  yield* ipc.handle(makeSetMode(lock));
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (environment.platform !== "darwin") return;
  const root = yield* directory;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
  yield* fs.watch(root).pipe(
    Stream.filter(
      ({ path }) =>
        path.endsWith("nagi-gate-state.json") || path.endsWith("nagi-gate-override.json"),
    ),
    Stream.runForEach(() =>
      Effect.sync(() => {
        for (const window of Electron.BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send(NAGI_GATE_CHANGED_CHANNEL);
        }
      }),
    ),
    Effect.catch(() => Effect.logWarning("Nagi mode file watch stopped")),
    Effect.forkScoped,
  );
});
