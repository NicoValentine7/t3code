import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

export const WAV_HEADER_BYTES = 44;

export function floatWavHeader(sampleRate: number, audioBytes: number): Uint8Array {
  const header = new Uint8Array(WAV_HEADER_BYTES);
  const view = new DataView(header.buffer);
  const text = new TextEncoder();
  for (const [offset, value] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const) {
    header.set(text.encode(value), offset);
  }
  view.setUint32(4, 36 + audioBytes, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 32, true);
  view.setUint32(40, audioBytes, true);
  return header;
}

export const appendWav = Effect.fn("NagiRecording.appendWav")(function* (
  path: string,
  rate: number,
  pcm: Uint8Array,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(path, { flag: "r+", noFollow: true });
      const { size } = yield* file.stat;
      const validBytes = Math.max(0, Number(size) - WAV_HEADER_BYTES);
      const complete = validBytes - (validBytes % 4);
      if (complete !== validBytes) yield* file.truncate(WAV_HEADER_BYTES + complete);
      yield* file.seek(BigInt(WAV_HEADER_BYTES + complete), "start");
      yield* file.writeAll(pcm);
      yield* file.seek(0n, "start");
      yield* file.writeAll(floatWavHeader(rate, complete + pcm.byteLength));
      yield* file.sync;
    }),
  );
});
