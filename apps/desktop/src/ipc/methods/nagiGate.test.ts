import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { readNagiGateState, writeNagiGateMode } from "./nagiGate.ts";

it.effect("enforces a just-started rest without waiting for the agent's next state refresh", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const until = "2026-12-06T00:30:00Z";
    yield* TestClock.setTime(Date.parse("2026-12-06T00:00:00Z"));
    const write = (name: string, value: unknown) =>
      fs.writeFileString(path.join(root, name), JSON.stringify(value));
    yield* write("nagi-gate-override.json", { mode: "write_only", until });
    assert.equal((yield* readNagiGateState(root))?.mode, "write_only");

    yield* writeNagiGateMode(root, "briefing");
    assert.equal((yield* readNagiGateState(root))?.mode, "write_only");

    yield* writeNagiGateMode(root, "active");
    assert.deepEqual(yield* readNagiGateState(root), {
      version: 1,
      source: "manual",
      mode: "active",
      until,
      calendarAccess: "unavailable",
      changes: [],
    });

    yield* write("nagi-gate-state.json", {
      version: 1,
      mode: "write_only",
      source: "manual",
      until,
      calendarAccess: "disabled",
      changes: [],
    });
    yield* TestClock.setTime(Date.parse(until));
    assert.isNull(yield* readNagiGateState(root));

    yield* write("nagi-gate-override.json", { mode: "active" });
    assert.equal((yield* readNagiGateState(root))?.mode, "active");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
);
