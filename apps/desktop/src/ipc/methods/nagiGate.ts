import { NagiGateModeSchema, NagiGateStateSchema, type NagiGateState } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { NAGI_GATE_STATE_CHANNEL, NAGI_GATE_VOICE_CHANNEL } from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

class NagiGateDecodeError extends Schema.TaggedError<NagiGateDecodeError>()(
  "NagiGateDecodeError",
  {},
) {}

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(NagiGateStateSchema));
const decodeOverride = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ mode: NagiGateModeSchema, until: Schema.optional(Schema.String) }),
  ),
);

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

export const getNagiGateState = makeIpcMethod({
  channel: NAGI_GATE_STATE_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(NagiGateStateSchema),
  handler: Effect.fn("desktop.ipc.nagiGate.getState")(function* () {
    const root = yield* directory;
    return yield* readNagiGateState(root);
  }),
});

export const queueNagiGateVoice = makeIpcMethod({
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
