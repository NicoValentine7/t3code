import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Commander: the receptionist turns a request into a job plan, and the server (not the
 * conversation model) checks the plan, starts every independent node at once, and aggregates the
 * results once. The routing data mirrors agent-harness-core's `overlay-personal/routing/tiers.json`
 * (schema_version 1), distributed to `~/.config/agent-routing/tiers.json`.
 */

export const CommanderEffort = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);
export type CommanderEffort = typeof CommanderEffort.Type;

export const CommanderRole = Schema.Literals(["reception", "work", "ui", "backend"]);
export type CommanderRole = typeof CommanderRole.Type;

const NonEmptyStringList = Schema.Array(TrimmedNonEmptyString);

export const CommanderRoutingTarget = Schema.Struct({
  provider: TrimmedNonEmptyString,
  model: Schema.optionalKey(TrimmedNonEmptyString),
  effort: Schema.optionalKey(CommanderEffort),
  environment: Schema.optionalKey(TrimmedNonEmptyString),
});
export type CommanderRoutingTarget = typeof CommanderRoutingTarget.Type;

export const CommanderRoutingProvider = Schema.Struct({
  label: Schema.optionalKey(Schema.String),
  models: NonEmptyStringList,
  efforts: Schema.Array(CommanderEffort),
  roles: Schema.Array(CommanderRole),
  environments: Schema.optionalKey(NonEmptyStringList),
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  max_concurrent: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type CommanderRoutingProvider = typeof CommanderRoutingProvider.Type;

export const CommanderRoutingTier = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  role: CommanderRole,
  mode: Schema.Literals(["direct", "delegate"]),
  summary: Schema.optionalKey(Schema.String),
  candidates: Schema.optionalKey(Schema.Array(CommanderRoutingTarget)),
});
export type CommanderRoutingTier = typeof CommanderRoutingTier.Type;

export const CommanderRouting = Schema.Struct({
  schema_version: Schema.Literal(1),
  policy_version: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  environments: Schema.Record(
    Schema.String,
    Schema.Struct({
      label: Schema.optionalKey(Schema.String),
      t3_environment_id: TrimmedNonEmptyString,
    }),
  ),
  providers: Schema.Record(Schema.String, CommanderRoutingProvider),
  reception: Schema.Struct({
    forbidden_model_prefixes: NonEmptyStringList,
    order: Schema.Array(CommanderRoutingTarget),
  }),
  failover: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(CommanderRoutingTarget))),
  tiers: Schema.Array(CommanderRoutingTier),
});
export type CommanderRouting = typeof CommanderRouting.Type;

export const CommanderNodeId = TrimmedNonEmptyString.pipe(Schema.brand("CommanderNodeId"));
export type CommanderNodeId = typeof CommanderNodeId.Type;

/** One unit of work in a plan: what to make, what it waits for, and which paths it may write. */
export const CommanderNode = Schema.Struct({
  id: CommanderNodeId,
  goal: TrimmedNonEmptyString,
  deliverable: TrimmedNonEmptyString,
  dependsOn: Schema.Array(CommanderNodeId),
  /** Repository-relative paths or directory prefixes (`dir/`, `dir/**`) the node may change. */
  ownedPaths: Schema.Array(TrimmedNonEmptyString),
  tier: TrimmedNonEmptyString,
});
export type CommanderNode = typeof CommanderNode.Type;

export const CommanderOwnershipConflictPolicy = Schema.Literals(["serialize", "reject"]);
export type CommanderOwnershipConflictPolicy = typeof CommanderOwnershipConflictPolicy.Type;

export const CommanderJob = Schema.Struct({
  id: TrimmedNonEmptyString,
  request: TrimmedNonEmptyString,
  /** The model that wrote the plan. The dispatcher never consults it. */
  plannedBy: Schema.optionalKey(CommanderRoutingTarget),
  ownershipConflict: Schema.optionalKey(CommanderOwnershipConflictPolicy),
  nodes: Schema.Array(CommanderNode).check(Schema.isMinLength(1)),
});
export type CommanderJob = typeof CommanderJob.Type;

/** Why a plan cannot start. `ownership-conflict` pairs a node and its path with another's. */
export const CommanderPlanIssue = Schema.Union([
  Schema.Struct({ type: Schema.Literal("duplicate-node"), nodeId: CommanderNodeId }),
  Schema.Struct({
    type: Schema.Literal("unknown-dependency"),
    nodeId: CommanderNodeId,
    dependsOn: CommanderNodeId,
  }),
  Schema.Struct({
    type: Schema.Literal("unknown-tier"),
    nodeId: CommanderNodeId,
    tier: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("direct-tier"),
    nodeId: CommanderNodeId,
    tier: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("cycle"), path: Schema.Array(CommanderNodeId) }),
  Schema.Struct({
    type: Schema.Literal("ownership-conflict"),
    nodeIds: Schema.Array(CommanderNodeId),
    paths: Schema.Array(Schema.String),
  }),
]);
export type CommanderPlanIssue = typeof CommanderPlanIssue.Type;

export const CommanderExecutionTarget = Schema.Struct({
  provider: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  effort: CommanderEffort,
  environment: Schema.optionalKey(TrimmedNonEmptyString),
  t3EnvironmentId: Schema.optionalKey(TrimmedNonEmptyString),
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** Position among the tier's candidates with failover chains expanded; 0 is the first choice. */
  failoverStep: Schema.Int,
});
export type CommanderExecutionTarget = typeof CommanderExecutionTarget.Type;

export const CommanderNodeStatus = Schema.Literals([
  "blocked",
  "ready",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type CommanderNodeStatus = typeof CommanderNodeStatus.Type;

export const CommanderNodeResult = Schema.Struct({
  nodeId: CommanderNodeId,
  status: Schema.Literals(["succeeded", "failed", "cancelled"]),
  target: Schema.optionalKey(CommanderExecutionTarget),
  summary: Schema.String,
  attempts: Schema.Int,
});
export type CommanderNodeResult = typeof CommanderNodeResult.Type;

export const CommanderAggregate = Schema.Struct({
  jobId: TrimmedNonEmptyString,
  status: Schema.Literals(["succeeded", "partial", "failed", "cancelled"]),
  results: Schema.Array(CommanderNodeResult),
});
export type CommanderAggregate = typeof CommanderAggregate.Type;
