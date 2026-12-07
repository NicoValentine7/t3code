import {
  CommanderPlanIssue,
  type CommanderAggregate,
  type CommanderJob,
  type CommanderNodeId,
  type CommanderRouting,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import {
  CommanderDispatchState,
  type CommanderLaunch,
  type CommanderNodeAmendment,
  type CommanderRunOutcome,
} from "./CommanderDispatcher.ts";
import { inspectCommanderPlan } from "./CommanderPlan.ts";

/** Starts one node on its target, e.g. a delegated child thread, and reports how it ended. */
export interface CommanderRuntime {
  readonly run: (launch: CommanderLaunch) => Effect.Effect<CommanderRunOutcome>;
}

export interface CommanderJobHandle {
  readonly cancel: (nodeId: CommanderNodeId) => Effect.Effect<void>;
  readonly amend: (
    nodeId: CommanderNodeId,
    amendment: CommanderNodeAmendment,
  ) => Effect.Effect<void>;
  /** Completes once, after every node has finished. */
  readonly aggregate: Effect.Effect<CommanderAggregate>;
  readonly dispatch: CommanderDispatchState;
}

export class CommanderPlanRejected extends Schema.TaggedError<CommanderPlanRejected>()(
  "CommanderPlanRejected",
  { issues: Schema.Array(CommanderPlanIssue) },
) {
  override get message() {
    return `Commander plan rejected: ${this.issues.map((issue) => issue.type).join(", ")}`;
  }
}

/** Every node's state after the runner applied a change and launched what it could. */
export type CommanderSnapshot = ReturnType<CommanderDispatchState["snapshot"]>;

type Message =
  | {
      readonly type: "done";
      readonly nodeId: CommanderNodeId;
      readonly attempt: number;
      readonly outcome: CommanderRunOutcome;
    }
  | { readonly type: "cancel"; readonly nodeId: CommanderNodeId }
  | {
      readonly type: "amend";
      readonly nodeId: CommanderNodeId;
      readonly amendment: CommanderNodeAmendment;
    };

const runFailed: CommanderRunOutcome = { type: "failed", summary: "実行が異常終了しました" };

/**
 * Inspect a job's plan and run it: all independent nodes start at once on the server, without a
 * conversation model deciding what runs next. Corrections and cancellations are applied between
 * runs; the aggregate is delivered once. Runs end with the scope.
 */
export const startCommanderJob = Effect.fn("CommanderRunner.startCommanderJob")(function* (input: {
  readonly job: CommanderJob;
  readonly routing: CommanderRouting;
  readonly runtime: CommanderRuntime;
  readonly exhaustedProviders?: Iterable<string>;
  /** Called after every change, e.g. to publish progress. */
  readonly onSettle?: (snapshot: CommanderSnapshot) => Effect.Effect<void>;
}): Effect.fn.Return<CommanderJobHandle, CommanderPlanRejected, Scope.Scope> {
  const inspection = inspectCommanderPlan(input.job, input.routing);
  if (!inspection.ok) return yield* new CommanderPlanRejected({ issues: inspection.issues });
  const dispatch = new CommanderDispatchState(
    inspection.plan,
    input.routing,
    input.exhaustedProviders ? { exhaustedProviders: input.exhaustedProviders } : {},
  );
  const messages = yield* Queue.unbounded<Message>();
  const aggregate = yield* Deferred.make<CommanderAggregate>();
  const runs = new Map<CommanderNodeId, Fiber.Fiber<void>>();

  const launch = Effect.gen(function* () {
    for (const started of dispatch.launchReady()) {
      const fiber = yield* input.runtime.run(started).pipe(
        Effect.exit,
        Effect.map((exit) => (Exit.isSuccess(exit) ? exit.value : runFailed)),
        Effect.flatMap((outcome) =>
          Queue.offer(messages, {
            type: "done",
            nodeId: started.nodeId,
            attempt: started.attempt,
            outcome,
          }),
        ),
        Effect.asVoid,
        Effect.forkScoped,
      );
      runs.set(started.nodeId, fiber);
    }
  });
  const stop = (nodeIds: ReadonlyArray<CommanderNodeId>) =>
    Effect.forEach(
      nodeIds,
      (nodeId) => {
        const fiber = runs.get(nodeId);
        runs.delete(nodeId);
        return fiber ? Fiber.interrupt(fiber) : Effect.void;
      },
      { discard: true },
    );
  const settle = Effect.gen(function* () {
    yield* launch;
    if (input.onSettle) yield* input.onSettle(dispatch.snapshot());
    const result = dispatch.takeAggregate();
    if (result) yield* Deferred.succeed(aggregate, result);
    return result !== undefined;
  });

  yield* Effect.gen(function* () {
    if (yield* settle) return;
    while (true) {
      const message = yield* Queue.take(messages);
      if (message.type === "done") {
        if (dispatch.report(message.nodeId, message.attempt, message.outcome)) {
          runs.delete(message.nodeId);
        }
      } else if (message.type === "cancel") {
        yield* stop(dispatch.cancel(message.nodeId));
      } else {
        yield* stop(dispatch.amend(message.nodeId, message.amendment).stop);
      }
      if (yield* settle) return;
    }
  }).pipe(Effect.forkScoped);

  return {
    cancel: (nodeId) => Queue.offer(messages, { type: "cancel", nodeId }).pipe(Effect.asVoid),
    amend: (nodeId, amendment) =>
      Queue.offer(messages, { type: "amend", nodeId, amendment }).pipe(Effect.asVoid),
    aggregate: Deferred.await(aggregate),
    dispatch,
  } satisfies CommanderJobHandle;
});
