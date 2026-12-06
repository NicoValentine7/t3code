import {
  NagiRecordingAppendSchema,
  NagiRecordingIdSchema,
  NagiRecordingRateSchema,
  NagiRecordingSealSchema,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { appendWav, floatWavHeader } from "../../speech/NagiRecording.ts";
import { NAGI_RECORDING_APPEND, NAGI_RECORDING_SEAL, NAGI_RECORDING_START } from "../channels.ts";
import { DesktopIpc, makeIpcMethod } from "../DesktopIpc.ts";

class NagiRecordingError extends Schema.TaggedError<NagiRecordingError>()(
  "NagiRecordingError",
  {},
) {}

interface Recording {
  readonly owner: number;
  readonly wave: string;
  readonly metadata: string;
  readonly sampleRate: number;
  readonly startedAt: string;
  readonly next: number;
  readonly frames: number;
}

export const installNagiRecording = Effect.fn("desktop.ipc.installNagiRecording")(function* () {
  const ipc = yield* DesktopIpc;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const sessions = new Map<string, Recording>();
  const archive = environment.path.join(environment.stateDir, "nagi-recordings");

  const saveMetadata = (metadata: string, startedAt: string, sampleRate: number, status: string) =>
    fs
      .writeFileString(metadata + ".tmp", JSON.stringify({ startedAt, sampleRate, status }), {
        mode: 0o600,
      })
      .pipe(Effect.andThen(fs.rename(metadata + ".tmp", metadata)));

  if (environment.platform === "darwin" && (yield* fs.exists(archive))) {
    yield* fs.readDirectory(archive).pipe(
      Effect.flatMap((months) =>
        Effect.forEach(
          months.filter((month) => /^\d{4}-\d{2}$/.test(month)),
          (month) =>
            Effect.gen(function* () {
              const folder = environment.path.join(archive, month);
              const ids = yield* fs.readDirectory(folder);
              yield* Effect.forEach(
                ids.filter((id) => /^[a-f0-9-]{36}$/.test(id)),
                (id) =>
                  Effect.gen(function* () {
                    if (sessions.has(id)) return;
                    const home = environment.path.join(folder, id);
                    const metadata = environment.path.join(home, "recording.json");
                    const decode = Schema.decodeUnknownEffect(
                      Schema.fromJsonString(
                        Schema.Struct({
                          startedAt: Schema.String,
                          sampleRate: NagiRecordingRateSchema,
                          status: Schema.String,
                        }),
                      ),
                    );
                    const saved = yield* fs.readFileString(metadata).pipe(Effect.flatMap(decode));
                    if (saved.status !== "recording") return;
                    yield* appendWav(
                      environment.path.join(home, "audio.wav"),
                      saved.sampleRate,
                      new Uint8Array(),
                    );
                    yield* saveMetadata(metadata, saved.startedAt, saved.sampleRate, "interrupted");
                  }).pipe(
                    lock.withPermits(1),
                    Effect.catch(() => Effect.logWarning("Nagi recording could not be recovered")),
                  ),
              );
            }),
        ),
      ),
      Effect.catch(() => Effect.logWarning("Nagi recording recovery could not scan the archive")),
      Effect.forkScoped,
    );
  }

  yield* ipc.handle(
    makeIpcMethod({
      channel: NAGI_RECORDING_START,
      payload: NagiRecordingRateSchema,
      result: NagiRecordingIdSchema,
      handler: Effect.fn("desktop.nagiRecording.start")(function* (sampleRate, event) {
        if (environment.platform !== "darwin" || event === undefined)
          return yield* new NagiRecordingError();
        for (const [id, session] of sessions) {
          if (session.owner === event.sender.id) sessions.delete(id);
        }
        const startedAt = DateTime.formatIso(yield* DateTime.now);
        const id = yield* random.uuidV4();
        const folder = environment.path.join(archive, startedAt.slice(0, 7), id);
        yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 });
        const wave = environment.path.join(folder, "audio.wav");
        const metadata = environment.path.join(folder, "recording.json");
        yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fs.open(wave, { flag: "wx", mode: 0o600, noFollow: true });
            yield* file.writeAll(floatWavHeader(sampleRate, 0));
            yield* file.sync;
          }),
        );
        yield* saveMetadata(metadata, startedAt, sampleRate, "recording");
        sessions.set(id, {
          owner: event.sender.id,
          wave,
          metadata,
          sampleRate,
          startedAt,
          next: 0,
          frames: 0,
        });
        return id;
      }, lock.withPermits(1)),
    }),
  );

  yield* ipc.handle(
    makeIpcMethod({
      channel: NAGI_RECORDING_APPEND,
      payload: NagiRecordingAppendSchema,
      result: Schema.Void,
      handler: Effect.fn("desktop.nagiRecording.append")(function* ({ id, sequence, pcm }, event) {
        const session = sessions.get(id);
        const frames = (session?.frames ?? 0) + pcm.byteLength / 4;
        if (
          !session ||
          session.owner !== event?.sender.id ||
          session.next !== sequence ||
          pcm.byteLength === 0 ||
          pcm.byteLength % 4 !== 0 ||
          frames > session.sampleRate * 300
        ) {
          return yield* new NagiRecordingError();
        }
        yield* appendWav(session.wave, session.sampleRate, pcm);
        sessions.set(id, { ...session, next: sequence + 1, frames });
      }, lock.withPermits(1)),
    }),
  );

  yield* ipc.handle(
    makeIpcMethod({
      channel: NAGI_RECORDING_SEAL,
      payload: NagiRecordingSealSchema,
      result: Schema.Void,
      handler: Effect.fn("desktop.nagiRecording.seal")(function* ({ id, status }, event) {
        const session = sessions.get(id);
        if (!session || session.owner !== event?.sender.id) return yield* new NagiRecordingError();
        yield* appendWav(session.wave, session.sampleRate, new Uint8Array());
        yield* saveMetadata(session.metadata, session.startedAt, session.sampleRate, status);
        sessions.delete(id);
      }, lock.withPermits(1)),
    }),
  );
});
