import type {
  CommanderJob,
  CommanderNode,
  CommanderNodeId,
  CommanderPlanIssue,
  CommanderRouting,
} from "@t3tools/contracts";

/** An edge the inspector added so two nodes that write the same paths never run together. */
export interface CommanderSerializedEdge {
  readonly before: CommanderNodeId;
  readonly after: CommanderNodeId;
  readonly paths: readonly [string, string];
}

export interface CommanderPlan {
  readonly job: CommanderJob;
  /** Nodes in the order the plan declared them; ties launch in this order. */
  readonly nodes: ReadonlyArray<CommanderNode>;
  /** Declared dependencies plus the serialized edges. */
  readonly dependencies: ReadonlyMap<CommanderNodeId, ReadonlySet<CommanderNodeId>>;
  readonly serialized: ReadonlyArray<CommanderSerializedEdge>;
  /** Groups that can run together, in order: every node's dependencies are in earlier groups. */
  readonly waves: ReadonlyArray<ReadonlyArray<CommanderNodeId>>;
}

export type CommanderPlanInspection =
  | { readonly ok: true; readonly plan: CommanderPlan }
  | { readonly ok: false; readonly issues: ReadonlyArray<CommanderPlanIssue> };

/** `dir/**`, `dir/` and `dir` all mean the directory and everything under it; `.`/`**` mean all. */
const normalizeOwnedPath = (path: string): string => {
  let normalized = path
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/\*\*$/, "").replace(/\/$/, "");
  return normalized === "." || normalized === "**" || normalized === "*" ? "" : normalized;
};

export const ownedPathsOverlap = (left: string, right: string): boolean => {
  const a = normalizeOwnedPath(left);
  const b = normalizeOwnedPath(right);
  return a === "" || b === "" || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
};

const findOverlap = (
  left: CommanderNode,
  right: CommanderNode,
): readonly [string, string] | undefined => {
  for (const a of left.ownedPaths) {
    for (const b of right.ownedPaths) {
      if (ownedPathsOverlap(a, b)) return [a, b];
    }
  }
  return undefined;
};

const findCycle = (
  ids: ReadonlyArray<CommanderNodeId>,
  dependencies: ReadonlyMap<CommanderNodeId, ReadonlySet<CommanderNodeId>>,
): ReadonlyArray<CommanderNodeId> | undefined => {
  const state = new Map<CommanderNodeId, "visiting" | "done">();
  const stack: CommanderNodeId[] = [];
  const visit = (id: CommanderNodeId): ReadonlyArray<CommanderNodeId> | undefined => {
    const current = state.get(id);
    if (current === "done") return undefined;
    if (current === "visiting") return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, "visiting");
    stack.push(id);
    for (const dependency of dependencies.get(id) ?? []) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    stack.pop();
    state.set(id, "done");
    return undefined;
  };
  for (const id of ids) {
    const cycle = visit(id);
    if (cycle) return cycle;
  }
  return undefined;
};

/** Every node each node waits for, directly or through others. Assumes no cycles. */
const ancestorsOf = (
  ids: ReadonlyArray<CommanderNodeId>,
  dependencies: ReadonlyMap<CommanderNodeId, ReadonlySet<CommanderNodeId>>,
): Map<CommanderNodeId, Set<CommanderNodeId>> => {
  const result = new Map<CommanderNodeId, Set<CommanderNodeId>>();
  const collect = (id: CommanderNodeId): Set<CommanderNodeId> => {
    const known = result.get(id);
    if (known) return known;
    const ancestors = new Set<CommanderNodeId>();
    for (const dependency of dependencies.get(id) ?? []) {
      ancestors.add(dependency);
      for (const ancestor of collect(dependency)) ancestors.add(ancestor);
    }
    result.set(id, ancestors);
    return ancestors;
  };
  for (const id of ids) collect(id);
  return result;
};

const wavesOf = (
  ids: ReadonlyArray<CommanderNodeId>,
  dependencies: ReadonlyMap<CommanderNodeId, ReadonlySet<CommanderNodeId>>,
): CommanderNodeId[][] => {
  const placed = new Set<CommanderNodeId>();
  const waves: CommanderNodeId[][] = [];
  while (placed.size < ids.length) {
    const wave = ids.filter(
      (id) => !placed.has(id) && [...(dependencies.get(id) ?? [])].every((dep) => placed.has(dep)),
    );
    for (const id of wave) placed.add(id);
    waves.push(wave);
  }
  return waves;
};

/**
 * Check a plan before anything starts: unique ids, known dependencies and tiers, no cycles, and no
 * two unordered nodes writing the same paths. Overlapping nodes are serialized in declaration
 * order (`serialize`, the default) or rejected (`reject`).
 */
export const inspectCommanderPlan = (
  job: CommanderJob,
  routing: CommanderRouting,
): CommanderPlanInspection => {
  const issues: CommanderPlanIssue[] = [];
  const byId = new Map<CommanderNodeId, CommanderNode>();
  for (const node of job.nodes) {
    if (byId.has(node.id)) issues.push({ type: "duplicate-node", nodeId: node.id });
    else byId.set(node.id, node);
  }
  const tiers = new Map(routing.tiers.map((tier) => [tier.id, tier]));
  for (const node of byId.values()) {
    for (const dependency of node.dependsOn) {
      if (!byId.has(dependency)) {
        issues.push({ type: "unknown-dependency", nodeId: node.id, dependsOn: dependency });
      }
    }
    const tier = tiers.get(node.tier);
    if (!tier) issues.push({ type: "unknown-tier", nodeId: node.id, tier: node.tier });
    else if (tier.mode === "direct")
      issues.push({ type: "direct-tier", nodeId: node.id, tier: node.tier });
  }
  if (issues.length > 0) return { ok: false, issues };

  const ids = [...byId.keys()];
  const dependencies = new Map<CommanderNodeId, Set<CommanderNodeId>>(
    ids.map((id) => [id, new Set(byId.get(id)!.dependsOn)]),
  );
  const cycle = findCycle(ids, dependencies);
  if (cycle) return { ok: false, issues: [{ type: "cycle", path: cycle }] };

  const policy = job.ownershipConflict ?? "serialize";
  const serialized: CommanderSerializedEdge[] = [];
  let ancestors = ancestorsOf(ids, dependencies);
  for (const [index, earlier] of ids.entries()) {
    for (const later of ids.slice(index + 1)) {
      const overlap = findOverlap(byId.get(earlier)!, byId.get(later)!);
      if (!overlap) continue;
      if (ancestors.get(later)!.has(earlier) || ancestors.get(earlier)!.has(later)) continue;
      if (policy === "reject") {
        issues.push({ type: "ownership-conflict", nodeIds: [earlier, later], paths: overlap });
        continue;
      }
      // Both were unordered, so the new edge cannot close a cycle.
      dependencies.get(later)!.add(earlier);
      serialized.push({ before: earlier, after: later, paths: overlap });
      ancestors = ancestorsOf(ids, dependencies);
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    plan: {
      job,
      nodes: ids.map((id) => byId.get(id)!),
      dependencies,
      serialized,
      waves: wavesOf(ids, dependencies),
    },
  };
};
