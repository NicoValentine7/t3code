import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import {
  antigravityCliUsageWindows,
  antigravityOutputShowsModelTurn,
  makeAntigravityUsageProbe,
} from "./antigravityLegacyUsageLimits.ts";

type ProbeEnvironment = NonNullable<ChildProcess.CommandOptions["env"]>;

const SAMPLE_USAGE_STDOUT = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description: "You have used some of your weekly limit.",
              window: "weekly",
              remaining_fraction: 0.8182181119918823,
              reset_time: "2026-12-03T09:37:26Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description: "You have used some of your 5-hour limit.",
              window: "5h",
              remaining_fraction: 0.5849005579948425,
              reset_time: "2026-11-27T00:37:26Z",
            },
            {
              id: "gemini-disabled",
              name: "Unmetered",
              window: "weekly",
              remaining_fraction: 1,
              disabled: true,
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

function makeMockHandle(input: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly onKill?: () => void;
}): ChildProcessSpawner.ChildProcessHandle {
  const encoder = new TextEncoder();
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(42),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(input.exitCode ?? 0)),
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(input.exitCode ?? 0),
    }),
    isRunning: Effect.succeed(false),
    kill: () =>
      Effect.sync(() => {
        input.onKill?.();
      }),
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: input.stdout ? Stream.make(encoder.encode(input.stdout)) : Stream.empty,
    stderr: input.stderr ? Stream.make(encoder.encode(input.stderr)) : Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

describe("antigravityCliUsageWindows", () => {
  it("maps agy /usage JSON output into native Antigravity windows with pace durations", () => {
    const requestedAt = Date.parse("2026-11-26T21:54:00.000Z");
    const windows = antigravityCliUsageWindows(
      `startup notice\n${SAMPLE_USAGE_STDOUT}\n`,
      requestedAt,
    );
    expect(windows).toBeDefined();
    expect(windows).toHaveLength(4);
    expect(windows?.[0]).toEqual({
      id: "gemini-weekly",
      label: "Gemini · Weekly",
      kind: "weekly",
      usedPercent: (1 - 0.8182181119918823) * 100,
      resetsAt: "2026-12-03T09:37:26.000Z",
      windowDurationMins: 10_080,
    });
    expect(windows?.[1]).toEqual({
      id: "gemini-5h",
      label: "Gemini · 5-hour",
      kind: "session",
      usedPercent: (1 - 0.5849005579948425) * 100,
      resetsAt: "2026-11-27T00:37:26.000Z",
      windowDurationMins: 300,
    });
    // Epoch-zero sentinel timestamps on full 100% pools are omitted.
    expect(windows?.[2]).toEqual({
      id: "3p-weekly",
      label: "Claude & GPT (shared) · Weekly",
      kind: "weekly",
      usedPercent: 0,
      windowDurationMins: 10_080,
    });
    expect(windows?.[3]).toEqual({
      id: "3p-5h",
      label: "Claude & GPT (shared) · 5-hour",
      kind: "session",
      usedPercent: 0,
      windowDurationMins: 300,
    });
  });

  it("omits rolling full-window reset timestamps on untouched pools", () => {
    const requestedAt = Date.parse("2026-11-26T22:00:00.000Z");
    const stdout = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Argon",
              buckets: [
                {
                  id: "gemini-argon-5h",
                  window: "5h",
                  remaining_fraction: 1,
                  reset_time: "2026-11-27T03:00:00.000Z",
                },
              ],
            },
          ],
        },
      },
    });
    expect(antigravityCliUsageWindows(stdout, requestedAt)).toEqual([
      {
        id: "gemini-argon-5h",
        label: "Gemini Argon · 5-hour",
        kind: "session",
        usedPercent: 0,
        windowDurationMins: 300,
      },
    ]);
  });

  it("detects billed model turn envelopes so the probe can latch off", () => {
    expect(antigravityOutputShowsModelTurn(SAMPLE_USAGE_STDOUT)).toBe(false);
    expect(
      antigravityOutputShowsModelTurn(
        JSON.stringify({ status: "SUCCESS", num_turns: 1, conversation_id: "conv-1" }),
      ),
    ).toBe(true);
    expect(
      antigravityOutputShowsModelTurn(
        JSON.stringify({ status: "SUCCESS", num_turns: 0, conversation_id: "conv-2" }),
      ),
    ).toBe(true);
  });
});

describe("makeAntigravityUsageProbe", () => {
  it.effect("returns unsupported without spawning for API key auth methods", () =>
    Effect.gen(function* () {
      let spawns = 0;
      const spawner = ChildProcessSpawner.make(() => {
        spawns++;
        return Effect.succeed(makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT }));
      });
      const probe = yield* makeAntigravityUsageProbe({
        authMethod: "gemini-api-key",
        baseEnv: {},
        resolveExecutable: Effect.succeed({
          executablePath: "/usr/bin/agy",
          source: "managed",
          version: "1.5.14",
          managedVersionDirectory: null,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(HostProcess.Platform, "linux"),
          ),
        ),
      );
      const limits = yield* probe.probe;
      expect(limits.unavailable?.reason).toBe("unsupported");
      expect(spawns).toBe(0);
    }),
  );

  it.effect(
    "reads limits via agy -p /usage, strips sensitive env vars, and caches within TTL",
    () =>
      Effect.gen(function* () {
        const calls: Array<{
          readonly command: string;
          readonly args: ReadonlyArray<string>;
          readonly env: Record<string, string | undefined>;
        }> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          if (command._tag !== "StandardCommand") return Effect.die("Expected StandardCommand");
          calls.push({
            command: command.command,
            args: command.args.map(String),
            env: (command.options.env ?? {}) as Record<string, string | undefined>,
          });
          return Effect.succeed(makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT }));
        });
        const usage = yield* makeAntigravityUsageProbe({
          authMethod: "oauth-personal",
          profileDirectory: "/tmp/t3-profile",
          baseEnv: {
            PATH: "/usr/bin",
            HOME: "/tmp/host-user",
            GEMINI_API_KEY: "secret",
            SSH_CONNECTION: "10.0.0.1 12345 10.0.0.2 22",
            SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
            ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9999",
          },
          resolveExecutable: Effect.succeed({
            executablePath: "/opt/agy",
            source: "managed",
            version: "1.5.14",
            managedVersionDirectory: null,
          }),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Layer.succeed(HostProcess.Platform, "linux"),
            ),
          ),
        );
        const first = yield* usage.probe;
        expect(first.unavailable).toBeUndefined();
        expect(first.windows.map((w) => w.id)).toEqual([
          "3p-5h",
          "gemini-5h",
          "3p-weekly",
          "gemini-weekly",
        ]);
        expect(calls).toHaveLength(1);
        expect(calls[0]?.args).toEqual([
          "-p",
          "/usage",
          "--output-format",
          "json",
          "--print-timeout",
          "20s",
          "--log-file",
          "/dev/null",
        ]);
        expect(calls[0]?.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
        expect(calls[0]?.env.MSYS_NO_PATHCONV).toBe("1");
        expect(calls[0]?.env.GEMINI_HOME).toBe("/tmp/t3-profile");
        expect(calls[0]?.env.HOME).toBeDefined();
        expect(calls[0]?.env.HOME).not.toBe("/tmp/host-user");
        expect(calls[0]?.env.USERPROFILE).toBe(calls[0]?.env.HOME);
        expect(calls[0]?.env.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
        expect(calls[0]?.env.BROWSER).toBe("false");
        expect(calls[0]?.env.AGY_ACP_FORCE_FILE_STORAGE).toBe("1");
        expect(calls[0]?.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
        expect(calls[0]?.env.GEMINI_API_KEY).toBeUndefined();
        expect(calls[0]?.env.SSH_AUTH_SOCK).toBeUndefined();
        expect(calls[0]?.env.ANTIGRAVITY_LS_ADDRESS).toBeUndefined();

        // Subsequent probe within cache TTL does not respawn agy.
        const second = yield* usage.probe;
        expect(second).toEqual(first);
        expect(calls).toHaveLength(1);

        // Clearing cache allows a fresh read.
        yield* usage.clear;
        yield* usage.probe;
        expect(calls).toHaveLength(2);
      }),
  );

  it.effect("kills interactive sign-in and retries after the signed-out hold expires", () =>
    Effect.gen(function* () {
      let spawns = 0;
      let killed = false;
      let signedIn = false;
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") return Effect.die("Expected StandardCommand");
        expect(command.options.env?.BROWSER).toBe("cmd /c exit 1");
        expect(command.options.env?.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
        spawns++;
        if (signedIn) return Effect.succeed(makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT }));
        return Effect.succeed(
          makeMockHandle({
            stderr:
              "Authentication required. Please visit the URL to log in:\nhttps://accounts.google.com/...",
            onKill: () => {
              killed = true;
            },
          }),
        );
      });
      const usage = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        resolveExecutable: Effect.succeed({
          executablePath: "/opt/agy",
          source: "managed",
          version: "1.5.14",
          managedVersionDirectory: null,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(HostProcess.Platform, "win32"),
          ),
        ),
      );
      const first = yield* usage.probe;
      expect(killed).toBe(true);
      expect(first.unavailable?.reason).toBe("probeFailed");
      expect(spawns).toBe(1);

      signedIn = true;
      yield* TestClock.adjust("59 seconds");
      const second = yield* usage.probe;
      expect(second.unavailable?.reason).toBe("probeFailed");
      expect(spawns).toBe(1);

      yield* TestClock.adjust("1 second");
      expect((yield* usage.probe).windows).toHaveLength(4);
      expect(spawns).toBe(2);

      yield* usage.clear;
      yield* usage.probe;
      expect(spawns).toBe(3);
    }),
  );

  it.effect("falls back to the user home once and remembers it until cleared", () =>
    Effect.gen(function* () {
      const hostHome = "/tmp/keychain-user";
      const calls: Array<ProbeEnvironment> = [];
      let killed = false;
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") return Effect.die("Expected StandardCommand");
        const env = command.options.env ?? {};
        calls.push(env);
        return Effect.succeed(
          env.HOME === hostHome
            ? makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT })
            : makeMockHandle({
                stderr: "Authentication required. Please visit the URL",
                onKill: () => {
                  killed = true;
                },
              }),
        );
      });
      const usage = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        profileDirectory: "/tmp/t3-profile",
        userHome: `  ${hostHome}  `,
        baseEnv: {
          HOME: hostHome,
          BROWSER: "open",
          AGY_ACP_FORCE_FILE_STORAGE: "1",
          AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        },
        resolveExecutable: Effect.succeed({
          executablePath: "/opt/agy",
          source: "managed",
          version: "1.5.14",
          managedVersionDirectory: null,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(HostProcess.Platform, "darwin"),
          ),
        ),
      );

      expect((yield* usage.probe).windows).toHaveLength(4);
      expect(killed).toBe(true);
      expect(calls.map((env) => env.HOME)).toEqual([expect.any(String), hostHome]);
      expect(calls[0]?.HOME).not.toBe(hostHome);
      for (const env of calls) {
        expect(env.BROWSER).toBe("/usr/bin/false");
        expect(env.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
        expect(env.GEMINI_HOME).toBe("/tmp/t3-profile");
      }
      expect(calls[1]?.USERPROFILE).toBe(hostHome);
      expect(calls[1]?.AGY_ACP_FORCE_FILE_STORAGE).toBeUndefined();
      expect(calls[1]?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();

      yield* TestClock.adjust("60 seconds");
      expect((yield* usage.probe).windows).toHaveLength(4);
      expect(calls.slice(2).map((env) => env.HOME)).toEqual([hostHome]);
      yield* usage.clear;
      expect((yield* usage.probe).windows).toHaveLength(4);
      expect(calls.slice(3).map((env) => env.HOME)).toEqual([expect.any(String), hostHome]);
      expect(calls[3]?.HOME).not.toBe(hostHome);
    }),
  );

  it.effect.each([undefined, "/tmp/base-home", "/tmp/keychain-user"])(
    "only retries signed-out probes without a profile when the home differs from %s",
    (baseHome) =>
      Effect.gen(function* () {
        const hostHome = "/tmp/keychain-user";
        const homes: Array<ProbeEnvironment["HOME"]> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          if (command._tag !== "StandardCommand") return Effect.die("Expected StandardCommand");
          const home = command.options.env?.HOME;
          homes.push(home);
          return Effect.succeed(
            homes.length === 1
              ? makeMockHandle({ stdout: "Not logged in" })
              : makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT }),
          );
        });
        const usage = yield* makeAntigravityUsageProbe({
          authMethod: "oauth-personal",
          baseEnv: { HOME: baseHome },
          userHome: hostHome,
          resolveExecutable: Effect.succeed({
            executablePath: "/opt/agy",
            source: "managed",
            version: "1.5.14",
            managedVersionDirectory: null,
          }),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Layer.succeed(HostProcess.Platform, "linux"),
            ),
          ),
        );
        const result = yield* usage.probe;
        if (baseHome === hostHome) {
          expect(result.unavailable?.reason).toBe("probeFailed");
          expect(homes).toEqual([baseHome]);
        } else {
          expect(result.windows).toHaveLength(4);
          expect(homes).toEqual([baseHome, hostHome]);
        }
      }),
  );

  it.effect.each(["", "invalid JSON"])(
    "does not fall back after a non-authentication failure (%j)",
    (stdout) =>
      Effect.gen(function* () {
        let spawns = 0;
        const spawner = ChildProcessSpawner.make(() => {
          spawns++;
          return Effect.succeed(makeMockHandle({ stdout }));
        });
        const usage = yield* makeAntigravityUsageProbe({
          authMethod: "oauth-personal",
          baseEnv: {},
          userHome: "/tmp/keychain-user",
          resolveExecutable: Effect.succeed({
            executablePath: "/opt/agy",
            source: "managed",
            version: "1.5.14",
            managedVersionDirectory: null,
          }),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Layer.succeed(HostProcess.Platform, "linux"),
            ),
          ),
        );
        expect((yield* usage.probe).unavailable?.reason).toBe("probeFailed");
        expect(spawns).toBe(1);
      }),
  );

  it.effect("latches off permanently for a binary that executes /usage as a model turn", () =>
    Effect.gen(function* () {
      let spawns = 0;
      const spawner = ChildProcessSpawner.make(() => {
        spawns++;
        return Effect.succeed(
          makeMockHandle({
            stderr: "Not logged in",
            stdout: JSON.stringify({
              status: "SUCCESS",
              conversation_id: "billed-conv-1",
              num_turns: 1,
              response: "Here is your usage...",
            }),
          }),
        );
      });
      const usage = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        userHome: "/tmp/keychain-user",
        resolveExecutable: Effect.succeed({
          executablePath: "/opt/agy",
          source: "managed",
          version: "1.5.14",
          managedVersionDirectory: null,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(HostProcess.Platform, "linux"),
          ),
        ),
      );
      const first = yield* usage.probe;
      expect(first.unavailable?.reason).toBe("unsupported");
      expect(spawns).toBe(1);

      // Even after clear(), the same binary remains latched off.
      yield* usage.clear;
      const second = yield* usage.probe;
      expect(second.unavailable?.reason).toBe("unsupported");
      expect(spawns).toBe(1);
    }),
  );

  it.effect("retries transient --version failures instead of caching unsupported forever", () =>
    Effect.gen(function* () {
      let versionCalls = 0;
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") return Effect.die("Expected StandardCommand");
        if (command.args[0] === "--version") {
          versionCalls++;
          return versionCalls === 1
            ? Effect.succeed(makeMockHandle({ exitCode: 1, stderr: "transient error" }))
            : Effect.succeed(makeMockHandle({ exitCode: 0, stdout: "agy v1.5.14\n" }));
        }
        return Effect.succeed(makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT }));
      });
      const usage = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        resolveExecutable: Effect.succeed({
          executablePath: "/usr/local/bin/agy",
          source: "path",
          version: null,
          managedVersionDirectory: null,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(HostProcess.Platform, "linux"),
          ),
        ),
      );
      const first = yield* usage.probe;
      expect(first.unavailable?.reason).toBe("probeFailed");
      expect(versionCalls).toBe(1);

      const second = yield* usage.probe;
      expect(second.unavailable).toBeUndefined();
      expect(second.windows).toHaveLength(4);
      expect(versionCalls).toBe(2);
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "isolates HOME and symlinks .gemini/antigravity-cli to the profile's antigravity-acp directory",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const profileDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-antigravity-profile-test-",
          });
          const acpDir = path.join(profileDir, "antigravity-acp");
          yield* fs.makeDirectory(acpDir, { recursive: true });

          let observedHome: string | undefined;
          let observedLinkTarget: string | undefined;
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              if (command._tag !== "StandardCommand")
                return yield* Effect.die("Expected StandardCommand");
              const env = (command.options.env ?? {}) as Record<string, string | undefined>;
              observedHome = env.HOME;
              if (observedHome) {
                observedLinkTarget = yield* fs.readLink(
                  path.join(observedHome, ".gemini", "antigravity-cli"),
                );
              }
              return makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT });
            }),
          );

          const usage = yield* makeAntigravityUsageProbe({
            authMethod: "oauth-personal",
            profileDirectory: profileDir,
            baseEnv: { HOME: "/tmp/host-user" },
            resolveExecutable: Effect.succeed({
              executablePath: "/opt/agy",
              source: "managed",
              version: "1.5.14",
              managedVersionDirectory: null,
            }),
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Layer.succeed(HostProcess.Platform, "darwin"),
              ),
            ),
          );

          const limits = yield* usage.probe;
          expect(limits.unavailable).toBeUndefined();
          expect(observedHome).toBeDefined();
          expect(observedHome).not.toBe("/tmp/host-user");
          expect(observedLinkTarget).toBe(acpDir);
          // Scoped isolated HOME is cleaned up once the probe finishes.
          expect(yield* fs.exists(observedHome!)).toBe(false);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect("latches off when stdout exceeds the capture limit (truncated)", () =>
    Effect.gen(function* () {
      let spawns = 0;
      const oversized = "x".repeat(600 * 1024);
      const spawner = ChildProcessSpawner.make(() => {
        spawns++;
        return Effect.succeed(makeMockHandle({ stdout: oversized }));
      });
      const usage = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        baseEnv: {},
        resolveExecutable: Effect.succeed({
          executablePath: "/opt/agy",
          source: "managed",
          version: "1.5.14",
          managedVersionDirectory: null,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(HostProcess.Platform, "linux"),
          ),
        ),
      );
      const first = yield* usage.probe;
      expect(first.unavailable?.reason).toBe("unsupported");
      expect(spawns).toBe(1);

      yield* usage.clear;
      const second = yield* usage.probe;
      expect(second.unavailable?.reason).toBe("unsupported");
      expect(spawns).toBe(1);
    }),
  );

  it.effect(
    "kills and latches off immediately when a billed model turn hangs instead of exiting",
    () =>
      Effect.gen(function* () {
        let spawns = 0;
        let killed = false;
        const encoder = new TextEncoder();
        const spawner = ChildProcessSpawner.make(() => {
          spawns++;
          return Effect.gen(function* () {
            const exitDeferred = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(42),
              exitCode: Deferred.await(exitDeferred),
              exitStatus: Effect.map(Deferred.await(exitDeferred), (code) => ({
                _tag: "Exited",
                code,
              })),
              isRunning: Effect.succeed(!killed),
              kill: () =>
                Effect.sync(() => {
                  killed = true;
                }).pipe(
                  Effect.andThen(
                    Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(137)).pipe(
                      Effect.asVoid,
                    ),
                  ),
                ),
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.make(
                encoder.encode(
                  JSON.stringify({ status: "SUCCESS", num_turns: 1, conversation_id: "hang-1" }),
                ),
              ),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          });
        });

        const usage = yield* makeAntigravityUsageProbe({
          authMethod: "oauth-personal",
          baseEnv: {},
          resolveExecutable: Effect.succeed({
            executablePath: "/opt/agy",
            source: "managed",
            version: "1.5.14",
            managedVersionDirectory: null,
          }),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Layer.succeed(HostProcess.Platform, "linux"),
            ),
          ),
        );

        const first = yield* usage.probe;
        expect(killed).toBe(true);
        expect(first.unavailable?.reason).toBe("unsupported");
        expect(spawns).toBe(1);

        const second = yield* usage.probe;
        expect(second.unavailable?.reason).toBe("unsupported");
        expect(spawns).toBe(1);
      }),
  );

  it.effect(
    "uses junction on win32 and returns transient probeFailed without spawning when linking fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const profileDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-antigravity-win-profile-",
          });
          yield* fs.makeDirectory(path.join(profileDir, "antigravity-acp"), { recursive: true });

          const linkTypes: Array<"dir" | "junction"> = [];
          let shouldFailLink = true;
          let spawns = 0;
          const spawner = ChildProcessSpawner.make(() => {
            spawns++;
            return Effect.succeed(makeMockHandle({ stdout: SAMPLE_USAGE_STDOUT }));
          });

          const usage = yield* makeAntigravityUsageProbe({
            authMethod: "oauth-personal",
            profileDirectory: profileDir,
            baseEnv: {},
            resolveExecutable: Effect.succeed({
              executablePath: "/opt/agy",
              source: "managed",
              version: "1.5.14",
              managedVersionDirectory: null,
            }),
            linkDirectory: async (_target, _linkPath, type) => {
              linkTypes.push(type);
              if (shouldFailLink) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
            },
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Layer.succeed(HostProcess.Platform, "win32"),
              ),
            ),
          );

          const first = yield* usage.probe;
          expect(linkTypes).toEqual(["junction"]);
          expect(spawns).toBe(0);
          expect(first.unavailable?.reason).toBe("probeFailed");

          // Not held as signed-out: once linking succeeds, the next probe runs and succeeds.
          shouldFailLink = false;
          const second = yield* usage.probe;
          expect(linkTypes).toEqual(["junction", "junction"]);
          expect(spawns).toBe(1);
          expect(second.unavailable).toBeUndefined();
          expect(second.windows).toHaveLength(4);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
