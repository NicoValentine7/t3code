import {
  CommanderRouting,
  type CommanderEffort,
  type CommanderExecutionTarget,
  type CommanderRoutingTarget,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/** Decode `~/.config/agent-routing/tiers.json` (agent-harness-core validates it before it ships). */
export const decodeCommanderRouting = Schema.decodeUnknownSync(CommanderRouting);

const effortRank: Record<CommanderEffort, number> = {
  low: 0,
  medium: 1,
  high: 2,
  xhigh: 3,
  max: 4,
};

/** The strongest effort the provider offers that does not exceed the requested one. */
const clampEffort = (
  requested: CommanderEffort,
  offered: ReadonlyArray<CommanderEffort>,
): CommanderEffort | undefined => {
  const ascending = [...offered].sort((a, b) => effortRank[a] - effortRank[b]);
  return (
    ascending.findLast((effort) => effortRank[effort] <= effortRank[requested]) ?? ascending[0]
  );
};

/**
 * Every place a tier's work may run, best first: each tier candidate followed by its provider's
 * failover chain. Failover steps inherit the candidate's effort (clamped to what the provider
 * offers) and are dropped when the provider cannot take the tier's role, so a UI tier never falls
 * back to a backend-only provider. A provider limited to some environments is only used there.
 */
export const executionCandidates = (
  routing: CommanderRouting,
  tierId: string,
): ReadonlyArray<CommanderExecutionTarget> => {
  const tier = routing.tiers.find((candidate) => candidate.id === tierId);
  if (!tier || tier.mode === "direct") return [];
  const result: CommanderExecutionTarget[] = [];
  const seen = new Set<string>();
  const keyOf = (target: CommanderRoutingTarget) => {
    const model = target.model ?? routing.providers[target.provider]?.models[0];
    return `${target.provider}\u0000${model}\u0000${target.environment ?? ""}`;
  };
  // A target the tier names itself keeps the tier's settings and place, not a chain's.
  const named = new Set((tier.candidates ?? []).map(keyOf));
  const add = (
    target: CommanderRoutingTarget,
    inheritedEffort: CommanderEffort | undefined,
    fromChain: boolean,
  ) => {
    const key = keyOf(target);
    if (seen.has(key) || (fromChain && named.has(key))) return;
    const provider = routing.providers[target.provider];
    if (!provider || !provider.roles.includes(tier.role)) return;
    const model = target.model ?? provider.models[0];
    if (model === undefined || !provider.models.includes(model)) return;
    const requested = target.effort ?? inheritedEffort;
    const effort = requested === undefined ? undefined : clampEffort(requested, provider.efforts);
    if (effort === undefined) return;
    if (provider.environments && !provider.environments.includes(target.environment ?? "")) return;
    seen.add(key);
    const environment = target.environment ? routing.environments[target.environment] : undefined;
    result.push({
      provider: target.provider,
      model,
      effort,
      ...(target.environment ? { environment: target.environment } : {}),
      ...(environment ? { t3EnvironmentId: environment.t3_environment_id } : {}),
      ...(provider.options ? { options: provider.options } : {}),
      failoverStep: result.length,
    });
  };
  for (const candidate of tier.candidates ?? []) {
    add(candidate, candidate.effort, false);
    // A chain starts with the exhausted provider itself; the rest are where its work goes next.
    const chain = routing.failover?.[candidate.provider] ?? [];
    for (const step of chain.slice(1)) add(step, candidate.effort, true);
  }
  return result;
};

/** What the dispatcher knows about each provider right now. */
export interface CommanderProviderAvailability {
  /** Providers whose usage limit ran out; they are skipped until a new job starts. */
  readonly exhausted: ReadonlySet<string>;
  /** Nodes currently running per provider, compared with `max_concurrent`. */
  readonly running: ReadonlyMap<string, number>;
}

export type CommanderTargetResolution =
  | { readonly type: "target"; readonly target: CommanderExecutionTarget }
  /** Every usable provider is full; wait for a running node to finish. */
  | { readonly type: "wait" }
  /** No candidate is left: the tier is unknown or every provider's limit ran out. */
  | { readonly type: "unavailable" };

/** Pick the first candidate whose provider has usage left and a free slot. */
export const resolveExecutionTarget = (
  routing: CommanderRouting,
  tierId: string,
  availability: CommanderProviderAvailability,
): CommanderTargetResolution => {
  let full = false;
  for (const target of executionCandidates(routing, tierId)) {
    if (availability.exhausted.has(target.provider)) continue;
    const limit = routing.providers[target.provider]?.max_concurrent ?? 1;
    if ((availability.running.get(target.provider) ?? 0) >= limit) {
      full = true;
      continue;
    }
    return { type: "target", target };
  }
  return full ? { type: "wait" } : { type: "unavailable" };
};
