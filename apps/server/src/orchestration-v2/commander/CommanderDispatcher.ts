import type {
  CommanderAggregate,
  CommanderExecutionTarget,
  CommanderNode,
  CommanderNodeId,
  CommanderNodeResult,
  CommanderNodeStatus,
  CommanderRouting,
} from "@t3tools/contracts";

import type { CommanderPlan } from "./CommanderPlan.ts";
import { resolveExecutionTarget } from "./CommanderRouting.ts";

/** A node the runtime should start now. `attempt` identifies this run in later reports. */
export interface CommanderLaunch {
  readonly nodeId: CommanderNodeId;
  readonly node: CommanderNode;
  readonly target: CommanderExecutionTarget;
  readonly attempt: number;
}

export type CommanderRunOutcome =
  | { readonly type: "succeeded"; readonly summary: string }
  | { readonly type: "failed"; readonly summary: string }
  /** The provider's usage limit ran out; the node moves to the next candidate. */
  | { readonly type: "quota-exhausted"; readonly summary: string };

/** A correction to a node that has not finished. Dependencies and owned paths need a new plan. */
export interface CommanderNodeAmendment {
  readonly goal?: string;
  readonly deliverable?: string;
  readonly tier?: string;
}

interface NodeState {
  node: CommanderNode;
  status: CommanderNodeStatus;
  attempt: number;
  /** How many times the node was started. */
  runs: number;
  target?: CommanderExecutionTarget;
  summary: string;
}

const terminal = (status: CommanderNodeStatus) =>
  status === "succeeded" || status === "failed" || status === "cancelled";

/**
 * One Commander job's state. Launches come from the plan and routing data alone, so any planner
 * model gets the same runs; reports from cancelled or restarted runs are ignored by `attempt`.
 */
export class CommanderDispatchState {
  private readonly states = new Map<CommanderNodeId, NodeState>();
  private readonly order: ReadonlyArray<CommanderNodeId>;
  /** Serialized edges: the later node waits for the earlier one to finish, however it ends. */
  private readonly writesAfter = new Map<CommanderNodeId, CommanderNodeId[]>();
  private readonly exhausted = new Set<string>();
  private readonly running = new Map<string, number>();
  private aggregated = false;
  private nextAttempt = 1;

  private readonly plan: CommanderPlan;
  private readonly routing: CommanderRouting;

  constructor(
    plan: CommanderPlan,
    routing: CommanderRouting,
    options: { readonly exhaustedProviders?: Iterable<string> } = {},
  ) {
    this.plan = plan;
    this.routing = routing;
    for (const provider of options.exhaustedProviders ?? []) this.exhausted.add(provider);
    this.order = plan.nodes.map((node) => node.id);
    for (const edge of plan.serialized) {
      this.writesAfter.set(edge.after, [...(this.writesAfter.get(edge.after) ?? []), edge.before]);
    }
    for (const node of plan.nodes) {
      this.states.set(node.id, { node, status: "blocked", attempt: 0, runs: 0, summary: "" });
    }
    this.refreshReadiness();
  }

  status(nodeId: CommanderNodeId): CommanderNodeStatus | undefined {
    return this.states.get(nodeId)?.status;
  }

  snapshot(): ReadonlyArray<{
    readonly nodeId: CommanderNodeId;
    readonly status: CommanderNodeStatus;
    readonly target?: CommanderExecutionTarget;
  }> {
    return this.order.map((nodeId) => {
      const state = this.state(nodeId);
      return { nodeId, status: state.status, ...(state.target ? { target: state.target } : {}) };
    });
  }

  /** Start every ready node that has somewhere to run. */
  launchReady(): ReadonlyArray<CommanderLaunch> {
    const launches: CommanderLaunch[] = [];
    for (const nodeId of this.order) {
      const state = this.state(nodeId);
      if (state.status !== "ready") continue;
      const resolution = resolveExecutionTarget(this.routing, state.node.tier, {
        exhausted: this.exhausted,
        running: this.running,
      });
      if (resolution.type === "wait") continue;
      if (resolution.type === "unavailable") {
        this.finish(nodeId, "failed", "実行できる候補が残っていません（全候補の利用枠切れ）");
        continue;
      }
      state.status = "running";
      state.attempt = this.nextAttempt++;
      state.runs += 1;
      state.target = resolution.target;
      this.adjustRunning(resolution.target.provider, 1);
      launches.push({
        nodeId,
        node: state.node,
        target: resolution.target,
        attempt: state.attempt,
      });
    }
    return launches;
  }

  /** Record a run's end. Returns false when the report is for a run that no longer counts. */
  report(nodeId: CommanderNodeId, attempt: number, outcome: CommanderRunOutcome): boolean {
    const state = this.states.get(nodeId);
    if (!state || state.status !== "running" || state.attempt !== attempt) return false;
    this.release(state);
    if (outcome.type === "quota-exhausted") {
      if (state.target) this.exhausted.add(state.target.provider);
      state.status = "ready";
      state.summary = outcome.summary;
      return true;
    }
    this.finish(nodeId, outcome.type, outcome.summary);
    return true;
  }

  /**
   * Cancel a node and everything that waits on it. Returns the nodes whose runs must be stopped.
   */
  cancel(
    nodeId: CommanderNodeId,
    summary = "キャンセルされました",
  ): ReadonlyArray<CommanderNodeId> {
    const state = this.states.get(nodeId);
    if (!state || terminal(state.status)) return [];
    const stop = state.status === "running" ? [nodeId] : [];
    if (state.status === "running") this.release(state);
    this.finish(nodeId, "cancelled", summary);
    return stop;
  }

  /**
   * Correct a node that has not finished. A running node is restarted with the new spec; the
   * caller stops the returned run. A finished node cannot be amended.
   */
  amend(
    nodeId: CommanderNodeId,
    amendment: CommanderNodeAmendment,
  ): { readonly applied: boolean; readonly stop: ReadonlyArray<CommanderNodeId> } {
    const state = this.states.get(nodeId);
    if (!state || terminal(state.status)) return { applied: false, stop: [] };
    if (
      amendment.tier !== undefined &&
      !this.routing.tiers.some((tier) => tier.id === amendment.tier && tier.mode === "delegate")
    ) {
      return { applied: false, stop: [] };
    }
    state.node = {
      ...state.node,
      ...(amendment.goal !== undefined ? { goal: amendment.goal } : {}),
      ...(amendment.deliverable !== undefined ? { deliverable: amendment.deliverable } : {}),
      ...(amendment.tier !== undefined ? { tier: amendment.tier } : {}),
    };
    if (state.status !== "running") return { applied: true, stop: [] };
    this.release(state);
    state.status = "ready";
    return { applied: true, stop: [nodeId] };
  }

  /** The job's result, the first time every node has finished; undefined before and after. */
  takeAggregate(): CommanderAggregate | undefined {
    if (this.aggregated) return undefined;
    const states = this.order.map((nodeId) => this.state(nodeId));
    if (!states.every((state) => terminal(state.status))) return undefined;
    this.aggregated = true;
    const results: CommanderNodeResult[] = states.map((state) => ({
      nodeId: state.node.id,
      status: state.status as CommanderNodeResult["status"],
      ...(state.target ? { target: state.target } : {}),
      summary: state.summary,
      attempts: state.runs,
    }));
    const count = (status: CommanderNodeStatus) =>
      results.filter((result) => result.status === status).length;
    return {
      jobId: this.plan.job.id,
      status:
        count("succeeded") === results.length
          ? "succeeded"
          : count("cancelled") === results.length
            ? "cancelled"
            : count("succeeded") === 0
              ? "failed"
              : "partial",
      results,
    };
  }

  private state(nodeId: CommanderNodeId): NodeState {
    const state = this.states.get(nodeId);
    if (!state) throw new Error(`Unknown Commander node ${nodeId}`);
    return state;
  }

  private adjustRunning(provider: string, delta: number) {
    this.running.set(provider, Math.max(0, (this.running.get(provider) ?? 0) + delta));
  }

  private release(state: NodeState) {
    if (state.target) this.adjustRunning(state.target.provider, -1);
  }

  private finish(nodeId: CommanderNodeId, status: CommanderNodeResult["status"], summary: string) {
    const state = this.state(nodeId);
    state.status = status;
    state.summary = summary;
    if (status !== "succeeded") {
      // Nothing that needs this node's result can start; such dependents cannot be running yet.
      // Nodes only serialized behind it for shared paths still run once it has finished.
      for (const dependent of this.order) {
        const other = this.state(dependent);
        if (!terminal(other.status) && other.node.dependsOn.includes(nodeId)) {
          this.finish(dependent, "cancelled", `依存ノード ${nodeId} が完了しませんでした`);
        }
      }
    }
    this.refreshReadiness();
  }

  private refreshReadiness() {
    for (const nodeId of this.order) {
      const state = this.state(nodeId);
      if (state.status !== "blocked") continue;
      const needed = state.node.dependsOn.every(
        (dependency) => this.state(dependency).status === "succeeded",
      );
      const unblocked = (this.writesAfter.get(nodeId) ?? []).every((before) =>
        terminal(this.state(before).status),
      );
      if (needed && unblocked) state.status = "ready";
    }
  }
}
