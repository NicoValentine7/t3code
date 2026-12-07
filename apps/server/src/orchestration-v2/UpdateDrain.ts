import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlError from "effect/sql/SqlError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";

export interface UpdateDrainRequest {
  operation: "prepare" | "status" | "abort";
  updateId: string;
  generation: string;
  lease?: string | undefined;
}
interface UpdateDrainLease {
  updateId: string;
  generation: string;
  lease: string;
  expiresAt: number;
}
export type UpdateDrainReply =
  | { phase: "idle" | "conflict"; ready: false }
  | (UpdateDrainLease & {
      phase: "draining" | "ready";
      ready: boolean;
      reasons: readonly string[];
    });

export const makeUpdateDrain = Effect.fn("UpdateDrain.make")(function* (
  sql: SqlClient.SqlClient,
  wake: () => Effect.Effect<void>,
) {
  const permit = yield* Semaphore.make(1);
  let owner: UpdateDrainLease | undefined;
  let sealed = false;
  const expire = (now: number) => {
    if (owner !== undefined && now >= owner.expiresAt) {
      owner = undefined;
      sealed = false;
    }
  };
  // A provider can start its own tools without an outbox row. Its whole live turn must settle.
  const blockers = sql<{ reason: string }>`
    SELECT 'provider-turn' AS reason WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE status IN ('pending','starting','running','waiting'))
    UNION ALL SELECT 'run' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs AS r WHERE status IN ('running','waiting','preparing') OR
        (status='starting' AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox AS o WHERE
          o.thread_id=r.thread_id AND o.status='pending' AND o.effect_type='provider-turn.start'
          AND json_extract(o.payload_json,'$.runId')=r.run_id)))
    UNION ALL SELECT 'runtime-request' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status='pending')
    UNION ALL SELECT 'user-input' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items WHERE status IN ('pending','running','waiting')
        AND type IN ('secret_request','approval_request','user_input_request'))
    UNION ALL SELECT 'tool' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items WHERE status IN ('pending','running','waiting')
        AND type IN ('command_execution','dynamic_tool','file_change','file_search','web_search','subagent'))
    UNION ALL SELECT 'background-task' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE json_array_length(payload_json,'$.pendingBackgroundTasks') > 0)
    UNION ALL SELECT 'provider-session' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_provider_sessions WHERE status IN ('starting','running','waiting'))
    UNION ALL SELECT 'effect' WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_effect_outbox WHERE status='running')
  `;
  return {
    withClaim: <A, E, R>(claim: Effect.Effect<A, E, R>) => permit.withPermit(claim),
    claimPredicate(now: number) {
      if (owner === undefined || now >= owner.expiresAt) return sql`1 = 1`;
      if (sealed) return sql`0 = 1`;
      return sql`candidate.effect_type IN ('provider-turn.interrupt','runtime-request.respond','checkpoint.capture','delegated-tasks.stop')`;
    },
    request: (request: UpdateDrainRequest) =>
      permit.withPermit(
        Effect.gen(function* (): Effect.fn.Return<UpdateDrainReply, SqlError.SqlError> {
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          expire(now);
          if (owner === undefined) {
            if (request.operation !== "prepare") return { phase: "idle", ready: false };
            owner = {
              updateId: request.updateId,
              generation: request.generation,
              lease: SecureRandom.uuidV4Unsafe(),
              expiresAt: now + 60_000,
            };
          }
          if (
            owner.updateId !== request.updateId ||
            owner.generation !== request.generation ||
            (request.operation !== "prepare" && owner.lease !== request.lease)
          )
            return { phase: "conflict", ready: false };
          if (request.operation === "abort") {
            owner = undefined;
            sealed = false;
            yield* wake();
            return { phase: "idle", ready: false };
          }
          const reasons = (yield* blockers).map((row) => row.reason);
          expire(DateTime.toEpochMillis(yield* DateTime.now));
          if (owner === undefined) return { phase: "idle", ready: false };
          sealed = reasons.length === 0;
          return { ...owner, phase: sealed ? "ready" : "draining", ready: sealed, reasons };
        }),
      ),
  };
});
