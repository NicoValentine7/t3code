import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopHomeOwner from "./DesktopHomeOwner.ts";

const withTempHome = <A, E>(
  run: (
    userdata: string,
  ) => Effect.Effect<
    A,
    E,
    DesktopEnvironment.DesktopEnvironment | FileSystem.FileSystem | Path.Path | Scope.Scope
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-home-owner-" });
    yield* fs.makeDirectory(`${home}/userdata`, { recursive: true });
    return yield* run(`${home}/userdata`).pipe(
      Effect.provide(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: home,
          platform: "linux",
          processArch: "x64",
          appVersion: "0.0.0",
          appPath: "/repo",
          isPackaged: true,
          resourcesPath: "/missing/resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopHomeOwner.awaitHomeOwnershipRelease", () => {
  it.effect("waits for a shutting-down owner to release the lock, then gives up", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        assert.isTrue(yield* DesktopHomeOwner.awaitHomeOwnershipRelease());

        const lock = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        lock.exec("BEGIN EXCLUSIVE;");
        const released = yield* Effect.forkChild(DesktopHomeOwner.awaitHomeOwnershipRelease());
        yield* TestClock.adjust("5 seconds");
        lock.close();
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* Fiber.join(released));

        const held = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        held.exec("BEGIN EXCLUSIVE;");
        const owned = yield* Effect.forkChild(DesktopHomeOwner.awaitHomeOwnershipRelease());
        yield* TestClock.adjust("1 minute");
        assert.isFalse(yield* Fiber.join(owned));
        held.close();
      }),
    ),
  );
});

describe("DesktopHomeOwner.findRunningHome", () => {
  it.effect("adopts only a live lock owner whose loopback descriptor matches this home", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const origin = "http://127.0.0.1:3773";
        const environmentId = "local-test";
        const record = { pid: process.pid, port: 3773, origin, serverVersion: "0.1.13" };
        const writeRecord = (updates = {}) =>
          fs.writeFileString(
            `${userdata}/server-runtime.json`,
            JSON.stringify({ ...record, ...updates }),
          );
        yield* writeRecord();
        yield* fs.writeFileString(`${userdata}/environment-id`, environmentId);

        let probes = 0;
        let respondingId = environmentId;
        const probe = DesktopHomeOwner.findRunningHome().pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                probes++;
                assert.equal(request.url, `${origin}/.well-known/t3/environment`);
                return HttpClientResponse.fromWeb(
                  request,
                  Response.json({
                    environmentId: respondingId,
                    label: "Local environment",
                    serverVersion: record.serverVersion,
                    platform: { os: "darwin", arch: "arm64" },
                    capabilities: {},
                  }),
                );
              }),
            ),
          ),
        );

        const lock = yield* Effect.acquireRelease(
          Effect.sync(() => new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`)),
          (db) => Effect.sync(() => db.close()),
        );
        assert.isTrue(Option.isNone(yield* probe));
        lock.exec("BEGIN EXCLUSIVE;");
        yield* writeRecord({ origin: "http://192.0.2.1:3773" });
        assert.isTrue(Option.isNone(yield* probe));
        yield* writeRecord({ pid: 0 });
        assert.isTrue(Option.isNone(yield* probe));
        assert.equal(probes, 0);

        yield* writeRecord();
        respondingId = "different-home";
        assert.isTrue(Option.isNone(yield* probe));
        respondingId = environmentId;
        assert.deepStrictEqual(
          yield* probe,
          Option.some({ origin: new URL(origin), environmentId, pid: process.pid }),
        );
      }),
    ),
  );
});
