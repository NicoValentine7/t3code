import { describe, expect, it } from "@effect/vitest";
import { CommanderJob, CommanderNodeId, type CommanderRoutingTarget } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import type { CommanderLaunch, CommanderRunOutcome } from "./CommanderDispatcher.ts";
import { testRouting } from "./CommanderRouting.testkit.ts";
import {
  CommanderPlanRejected,
  startCommanderJob,
  type CommanderRuntime,
  type CommanderSnapshot,
} from "./CommanderRunner.ts";

const decodeJob = Schema.decodeUnknownSync(CommanderJob);
const N = CommanderNodeId.make;
const node = (id: string, dependsOn: string[], ownedPaths: string[], tier = "tier-m") => ({
  id,
  goal: `goal ${id}`,
  deliverable: `deliverable ${id}`,
  dependsOn,
  ownedPaths,
  tier,
});
const ok = (summary: string): CommanderRunOutcome => ({ type: "succeeded", summary });
const quotaExhausted: CommanderRunOutcome = { type: "quota-exhausted", summary: "limit" };
const statusOf = (snapshot: CommanderSnapshot, nodeId: string) =>
  snapshot.find((entry) => entry.nodeId === nodeId)?.status;

interface Started {
  readonly launch: CommanderLaunch;
  readonly done: Deferred.Deferred<CommanderRunOutcome>;
}

/** A runtime whose runs stay open until the test ends them, recording what ran at once. */
const makeMockRuntime = Effect.gen(function* () {
  const starts = yield* Queue.unbounded<Started>();
  const snapshots = yield* Queue.unbounded<CommanderSnapshot>();
  const log: string[] = [];
  const running = new Set<string>();
  let peak = 0;
  const runtime: CommanderRuntime = {
    run: (launch) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<CommanderRunOutcome>();
        running.add(launch.nodeId);
        peak = Math.max(peak, running.size);
        log.push(`start ${launch.nodeId} ${launch.target.provider}/${launch.target.model}`);
        yield* Queue.offer(starts, { launch, done });
        return yield* Deferred.await(done);
      }).pipe(
        Effect.ensuring(Effect.sync(() => running.delete(launch.nodeId))),
        Effect.onInterrupt(() => Effect.sync(() => log.push(`stop ${launch.nodeId}`))),
      ),
  };
  const settledWhere = (check: (snapshot: CommanderSnapshot) => boolean) =>
    Effect.gen(function* () {
      while (true) {
        const snapshot = yield* Queue.take(snapshots);
        if (check(snapshot)) return snapshot;
      }
    });
  return {
    runtime,
    log,
    running,
    peak: () => peak,
    nextStart: Queue.take(starts),
    onSettle: (snapshot: CommanderSnapshot) => Queue.offer(snapshots, snapshot).pipe(Effect.asVoid),
    settledWhere,
  };
});

const planners: ReadonlyArray<CommanderRoutingTarget> = [
  { provider: "antigravity", model: "gemini-4-carbon", effort: "high" },
  { provider: "claudeAgent", model: "claude-opus-5-5", effort: "high", environment: "20PCM-11" },
];

describe("startCommanderJob", () => {
  it.effect.each(planners)(
    "runs independent nodes at once whichever model planned it ($model)",
    (plannedBy) =>
      Effect.scoped(
        Effect.gen(function* () {
          const mock = yield* makeMockRuntime;
          const handle = yield* startCommanderJob({
            job: decodeJob({
              id: "job-parallel",
              request: "two independent changes, then a summary",
              plannedBy,
              nodes: [
                node("api", [], ["apps/server/src/api/"]),
                node("docs", [], ["docs/"], "tier-s"),
                node("summary", ["api", "docs"], ["notes/summary.md"], "tier-xs"),
              ],
            }),
            routing: testRouting,
            runtime: mock.runtime,
            onSettle: mock.onSettle,
          });

          const first = yield* mock.nextStart;
          const second = yield* mock.nextStart;
          const byId = new Map([first, second].map((started) => [started.launch.nodeId, started]));
          expect([...byId.keys()].toSorted()).toEqual(["api", "docs"]);
          expect(mock.running.size).toBe(2);
          const initial = yield* mock.settledWhere(() => true);
          expect(initial.map((entry) => entry.status)).toEqual(["running", "running", "blocked"]);

          yield* Deferred.succeed(byId.get(N("api"))!.done, ok("api done"));
          const afterApi = yield* mock.settledWhere((s) => statusOf(s, "api") === "succeeded");
          expect(statusOf(afterApi, "summary")).toBe("blocked");

          yield* Deferred.succeed(byId.get(N("docs"))!.done, ok("docs done"));
          const summary = yield* mock.nextStart;
          expect(summary.launch.nodeId).toBe("summary");
          yield* Deferred.succeed(summary.done, ok("summary done"));

          const aggregate = yield* handle.aggregate;
          expect(aggregate.status).toBe("succeeded");
          expect(aggregate.results.map((result) => result.summary)).toEqual([
            "api done",
            "docs done",
            "summary done",
          ]);
          expect(mock.peak()).toBe(2);
          expect(mock.log.toSorted()).toEqual([
            "start api codex/gpt-6.2-sol",
            "start docs codex/gpt-6.2-sol",
            "start summary codex/gpt-6.2-sol",
          ]);
        }),
      ),
  );

  it.effect("serializes two nodes that write the same paths", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const mock = yield* makeMockRuntime;
        const handle = yield* startCommanderJob({
          job: decodeJob({
            id: "job-conflict",
            request: "two edits to one file",
            nodes: [
              node("first", [], ["apps/web/src/a.ts"]),
              node("second", [], ["apps/web/src/"]),
            ],
          }),
          routing: testRouting,
          runtime: mock.runtime,
          onSettle: mock.onSettle,
        });
        const first = yield* mock.nextStart;
        expect(first.launch.nodeId).toBe("first");
        const initial = yield* mock.settledWhere(() => true);
        expect(statusOf(initial, "second")).toBe("blocked");
        yield* Deferred.succeed(first.done, ok("first"));
        const second = yield* mock.nextStart;
        expect(second.launch.nodeId).toBe("second");
        yield* Deferred.succeed(second.done, ok("second"));
        expect((yield* handle.aggregate).status).toBe("succeeded");
        expect(mock.peak()).toBe(1);
      }),
    ),
  );

  it.effect("refuses a plan whose overlapping writers must not be serialized", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const mock = yield* makeMockRuntime;
        const error = yield* startCommanderJob({
          job: decodeJob({
            id: "job-reject",
            request: "two edits to one file",
            ownershipConflict: "reject",
            nodes: [node("first", [], ["a.ts"]), node("second", [], ["a.ts"])],
          }),
          routing: testRouting,
          runtime: mock.runtime,
        }).pipe(Effect.flip);
        expect(error).toBeInstanceOf(CommanderPlanRejected);
        expect(error.issues.map((issue) => issue.type)).toEqual(["ownership-conflict"]);
        expect(mock.log).toEqual([]);
      }),
    ),
  );

  it.effect("moves work to Gemini Carbon when Codex's limit runs out mid-job", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const mock = yield* makeMockRuntime;
        const handle = yield* startCommanderJob({
          job: decodeJob({
            id: "job-quota",
            request: "two changes",
            nodes: [node("a", [], ["a/"]), node("b", [], ["b/"])],
          }),
          routing: testRouting,
          runtime: mock.runtime,
        });
        const first = yield* mock.nextStart;
        const second = yield* mock.nextStart;
        const byId = new Map([first, second].map((started) => [started.launch.nodeId, started]));
        expect(byId.get(N("a"))?.launch.target.provider).toBe("codex");
        yield* Deferred.succeed(byId.get(N("a"))!.done, quotaExhausted);
        const retry = yield* mock.nextStart;
        expect(retry.launch).toMatchObject({
          nodeId: "a",
          target: { provider: "antigravity", model: "gemini-4-carbon", effort: "high" },
        });
        yield* Deferred.succeed(byId.get(N("b"))!.done, ok("b on codex"));
        yield* Deferred.succeed(retry.done, ok("a on carbon"));
        const aggregate = yield* handle.aggregate;
        expect(aggregate.status).toBe("succeeded");
        expect(aggregate.results.map((result) => result.target?.provider)).toEqual([
          "antigravity",
          "codex",
        ]);
        expect(aggregate.results.map((result) => result.attempts)).toEqual([2, 1]);
      }),
    ),
  );

  it.effect("stops a cancelled run, cancels its dependents and reports once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const mock = yield* makeMockRuntime;
        const handle = yield* startCommanderJob({
          job: decodeJob({
            id: "job-cancel",
            request: "a change and its follow-up",
            nodes: [node("a", [], ["a/"]), node("b", ["a"], ["b/"])],
          }),
          routing: testRouting,
          runtime: mock.runtime,
        });
        const started = yield* mock.nextStart;
        expect(started.launch.nodeId).toBe("a");
        yield* handle.cancel(N("a"));
        const aggregate = yield* handle.aggregate;
        expect(aggregate.status).toBe("cancelled");
        expect(aggregate.results.map((result) => result.status)).toEqual([
          "cancelled",
          "cancelled",
        ]);
        expect(mock.log).toEqual(["start a codex/gpt-6.2-sol", "stop a"]);
        expect(handle.dispatch.takeAggregate()).toBeUndefined();
      }),
    ),
  );

  it.effect("restarts a running node with the corrected goal", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const mock = yield* makeMockRuntime;
        const handle = yield* startCommanderJob({
          job: decodeJob({
            id: "job-amend",
            request: "one change",
            nodes: [node("a", [], ["a/"])],
          }),
          routing: testRouting,
          runtime: mock.runtime,
        });
        const first = yield* mock.nextStart;
        expect(first.launch.node.goal).toBe("goal a");
        yield* handle.amend(N("a"), { goal: "corrected" });
        const second = yield* mock.nextStart;
        expect(second.launch.node.goal).toBe("corrected");
        expect(second.launch.attempt).not.toBe(first.launch.attempt);
        expect(mock.log).toContain("stop a");
        yield* Deferred.succeed(second.done, ok("corrected done"));
        const aggregate = yield* handle.aggregate;
        expect(aggregate.results[0]).toMatchObject({
          status: "succeeded",
          summary: "corrected done",
        });
      }),
    ),
  );
});
