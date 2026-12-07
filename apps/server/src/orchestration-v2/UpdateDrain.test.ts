// @effect-diagnostics nodeBuiltinImport:off -- exercise the guardian's Unix HTTP transport.
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Outbox from "./EffectOutbox.ts";
import { openUpdateDrainSocket } from "./UpdateDrainSocket.ts";
import type { UpdateDrainReply } from "./UpdateDrain.ts";

const layer = Layer.mergeAll(
  Outbox.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  NodeServices.layer,
).pipe(Layer.provide(NodeCrypto.layer));
const id = "64d62efc-b456-4eb9-9302-1cad204a6c71";
it.effect(
  "keeps work durable across a guardian drain and refuses competing, stale and expired leases",
  () =>
    Effect.gen(function* () {
      const store = yield* Outbox.EffectOutboxV2;
      const sql = yield* SqlClient.SqlClient;
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: "t3d-" });
      const socketPath = (yield* Path.Path).join(dir, `update-drain-${process.pid}.sock`);
      yield* openUpdateDrainSocket(dir, store.updateDrain);
      const call = (op: string, lease?: string, generation = "build-42") =>
        Effect.promise(
          () =>
            new Promise<{ status: number; body: UpdateDrainReply }>((resolve, reject) => {
              const req = NodeHttp.request(
                {
                  socketPath,
                  path: "/" + op,
                  method: "POST",
                  headers: {
                    "x-t3-update-id": id,
                    "x-t3-generation": generation,
                    ...(lease ? { "x-t3-lease": lease } : {}),
                  },
                },
                (res) => {
                  let text = "";
                  res.setEncoding("utf8");
                  res.on("data", (chunk) => (text += chunk));
                  res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
                  res.on("error", reject);
                },
              );
              req.on("error", reject);
              req.end();
            }),
        );
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json)
      VALUES ('cmd','t',1,'command_execution','running','2026-01-01','{}'),('approval','t',2,'approval_request','waiting','2026-01-01','{}')`;
      yield* store.enqueue([
        {
          id: "effect:start",
          commandId: CommandId.make("start"),
          threadId: ThreadId.make("t"),
          request: { type: "provider-turn.start", runId: RunId.make("r") },
        },
      ]);
      const { body: first } = yield* call("prepare");
      assert.equal(first.phase, "draining");
      if (first.phase !== "draining") return assert.fail("missing lease");
      assert.sameMembers([...first.reasons], ["tool", "user-input"]);
      assert.deepEqual((yield* call("prepare")).body, first);
      assert.equal((yield* call("prepare", undefined, "other-build")).status, 409);
      assert.equal((yield* call("abort", "stale")).status, 409);
      const claim = store.claimNext({ workerId: "worker" });
      assert.isTrue(Option.isNone(yield* claim));
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET status='completed' WHERE turn_item_id='approval'`;
      assert.deepInclude((yield* call("status", first.lease)).body, {
        ready: false,
        reasons: ["tool"],
      });
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET status='completed' WHERE turn_item_id='cmd'`;
      assert.deepInclude((yield* call("status", first.lease)).body, {
        ready: true,
        phase: "ready",
        reasons: [],
      });
      assert.isTrue(Option.isNone(yield* claim));
      assert.equal((yield* call("abort", first.lease)).body.phase, "idle");
      const { body: next } = yield* call("prepare");
      if (next.phase !== "ready") return assert.fail("missing next lease");
      assert.notEqual(next.lease, first.lease);
      assert.equal((yield* call("abort", first.lease)).status, 409);
      yield* TestClock.adjust("61 seconds");
      assert.equal((yield* call("status", next.lease)).body.phase, "idle");
      assert.equal(Option.getOrThrow(yield* claim).id, "effect:start");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
