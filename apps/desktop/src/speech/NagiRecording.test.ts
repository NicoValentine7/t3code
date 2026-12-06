import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { appendWav, floatWavHeader, WAV_HEADER_BYTES } from "./NagiRecording.ts";

it.effect("preserves acknowledged native PCM and recovers a partial final sample", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const wave = path.join(root, "audio.wav");
    const rate = 48_000;
    yield* fs.writeFile(wave, floatWavHeader(rate, 0), { mode: 0o600 });
    const pcm = new Uint8Array(new Float32Array([0.25, -0.25, 0.5]).buffer);
    yield* appendWav(wave, rate, pcm.subarray(0, 4));
    yield* appendWav(wave, rate, pcm.subarray(4));
    yield* fs.writeFile(wave, new Uint8Array([1, 2]), { flag: "a" });
    yield* appendWav(wave, rate, new Uint8Array());
    const audio = yield* fs.readFile(wave);
    const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
    assert.equal(view.getUint16(20, true), 3);
    assert.equal(view.getUint32(24, true), rate);
    assert.equal(view.getUint32(40, true), pcm.byteLength);
    assert.deepEqual([...audio.subarray(WAV_HEADER_BYTES)], [...pcm]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
