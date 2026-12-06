import {
  EnvironmentId,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { createModelSelection } from "@t3tools/shared/model";
import { evaluateProviderQuota, isQuotaRoutingProvider } from "@t3tools/shared/usageLimits";

export const COMPANY_COMMANDER_ENVIRONMENT = EnvironmentId.make(
  "354ffe7c-dd8a-4248-9d75-38352cd30dac",
);

interface CommanderEnvironment {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
}

const COMMANDER_MODELS = [
  {
    driver: "antigravity",
    models: ["gemini-4-carbon"],
    options: [{ id: "thought_level", value: "low" }],
  },
  // The owner talks to this model directly, so GPT / Codex stays out of the reception tiers.
  {
    driver: "antigravity",
    models: ["claude-opus-5-5", "claude-sonnet-5-5"],
    options: [{ id: "thought_level", value: "low" }],
  },
  {
    driver: "claudeAgent",
    models: ["claude-sonnet-5-5", "claude-opus-5-5"],
    options: [{ id: "effort", value: "low" }],
  },
] as const;

export interface CommanderCandidate {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly selection: ModelSelection;
  readonly tier: number;
}

export function resolveCommanderCandidates(
  source: CommanderEnvironment & { readonly remote: ReadonlyArray<CommanderEnvironment> },
  now: number,
): ReadonlyArray<CommanderCandidate> {
  const remote = source.remote.filter(
    ({ environmentId }) => environmentId === COMPANY_COMMANDER_ENVIRONMENT,
  );
  return COMMANDER_MODELS.flatMap(({ driver, models, options }, tier) =>
    (driver === "claudeAgent" ? remote : [source]).flatMap(({ environmentId, providers }) =>
      models.flatMap((model) =>
        providers
          .filter(
            (provider) =>
              provider.driver === driver &&
              isQuotaRoutingProvider(provider) &&
              provider.models.some(({ slug }) => slug === model) &&
              evaluateProviderQuota(provider, now, model).health !== "exhausted",
          )
          .map((provider) => ({
            environmentId,
            provider,
            selection: createModelSelection(provider.instanceId, model, options),
            tier,
          })),
      ),
    ),
  );
}

type RetryReason = "quota" | "authentication";

export function commanderFailure(failure: OrchestrationV2ProviderFailure): RetryReason | null {
  if (
    failure.class === "usage_limit" ||
    /^(?:429|resource_exhausted|quota_exhausted|usage_limited|rate_limit_exceeded|rate_limit_error)$/i.test(
      failure.code ?? "",
    ) ||
    (failure.class === "provider_error" &&
      /\b(?:HTTP 429|429 too many requests|rate limit(?:ed| exceeded| reached)|quota (?:has been )?(?:exhausted|exceeded|reached))\b/i.test(
        failure.message,
      ))
  ) {
    return "quota";
  }
  if (
    /^(?:401|unauthenticated|authentication_error|invalid_api_key|token_expired|validation_required)$/i.test(
      failure.code ?? "",
    ) ||
    (failure.class === "provider_error" &&
      /\b(?:HTTP 401|401 unauthorized|unauthenticated|authentication (?:failed|required|expired)|not (?:logged|signed) in|please (?:log|sign) in|(?:log|sign) in to|requires sign[- ]in|(?:access )?token (?:has )?expired)\b/i.test(
        failure.message,
      ))
  ) {
    return "authentication";
  }
  return null;
}

export interface CommanderFailureObservation {
  readonly failure: OrchestrationV2ProviderFailure;
  readonly canRetry: boolean;
}

export function observeCommanderRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs"> & {
    readonly turnItems: ReadonlyArray<
      | Extract<OrchestrationV2TurnItem, { type: "error" }>
      | {
          readonly type: Exclude<OrchestrationV2TurnItem["type"], "error">;
          readonly runId: OrchestrationV2TurnItem["runId"];
        }
    >;
    readonly messages: ReadonlyArray<
      Pick<OrchestrationV2ThreadProjection["messages"][number], "role">
    >;
    readonly runtimeRequests: ReadonlyArray<unknown>;
    readonly subagents: ReadonlyArray<unknown>;
    readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "limitRecovery">;
  },
  messageId: MessageId,
): CommanderFailureObservation | "pending" | null {
  const run = projection.runs.find(({ userMessageId }) => userMessageId === messageId);
  if (run === undefined) return "pending";
  const worked =
    projection.runs.length !== 1 ||
    projection.messages.some(({ role }) => role === "assistant") ||
    projection.runtimeRequests.length > 0 ||
    projection.subagents.length > 0 ||
    projection.turnItems.some(
      (item) =>
        item.runId === run.id &&
        item.type !== "user_message" &&
        item.type !== "error" &&
        item.type !== "notification" &&
        item.type !== "system_notice" &&
        item.type !== "checkpoint",
    );
  if (run.status === "failed") {
    const failure = latestRootProviderFailure(run, projection.turnItems);
    return failure === null
      ? null
      : { failure, canRetry: !worked && projection.thread.limitRecovery == null };
  }
  return !worked && ["preparing", "queued", "starting", "running"].includes(run.status)
    ? "pending"
    : null;
}

interface CommanderSubmission<A> {
  readonly transcript: string;
  readonly readCandidates: () => ReadonlyArray<CommanderCandidate>;
  readonly launch: (
    candidate: CommanderCandidate,
    transcript: string,
    previous: A | null,
  ) => Promise<A | null>;
  readonly observe: (attempt: A) => Promise<CommanderFailureObservation | null>;
  readonly onFailure?: (
    candidate: CommanderCandidate,
    outcome: { reason: RetryReason; canRetry: boolean; attempt: number },
  ) => void;
}

const DEFAULT_COOLDOWN_MS = 5 * 60_000;

export function createCommanderFailover(clock: () => number = Date.now) {
  const cooldowns = new Map<string, number>();
  const key = ({ environmentId, selection }: CommanderCandidate, model: string | null) =>
    JSON.stringify([environmentId, selection.instanceId, model]);
  const select = (candidates: ReadonlyArray<CommanderCandidate>) => {
    const now = clock();
    for (const [id, until] of cooldowns) {
      if (until <= now) cooldowns.delete(id);
    }
    return candidates.find(
      (candidate) =>
        !cooldowns.has(key(candidate, null)) &&
        !cooldowns.has(key(candidate, candidate.selection.model)),
    );
  };
  const recordFailure = (
    candidate: CommanderCandidate,
    observed: CommanderFailureObservation | null,
  ) => {
    if (observed === null) return null;
    const reason = commanderFailure(observed.failure);
    if (reason === null) return null;
    const now = clock();
    const reset = Date.parse(observed.failure.resetAt ?? "");
    const id = key(candidate, reason === "authentication" ? null : candidate.selection.model);
    const until = reset > now ? reset : now + DEFAULT_COOLDOWN_MS;
    cooldowns.set(id, Math.max(cooldowns.get(id) ?? 0, until));
    return { reason, canRetry: observed.canRetry };
  };
  const start = async <A>({
    transcript,
    readCandidates,
    launch,
    observe,
    onFailure,
  }: CommanderSubmission<A>) => {
    const candidate = select(readCandidates());
    if (!candidate) return null;
    const attempt = await launch(candidate, transcript, null);
    if (attempt === null) return null;
    const settled = (async () => {
      let current = { candidate, attempt };
      for (let number = 1; ; number += 1) {
        const observed = recordFailure(current.candidate, await observe(current.attempt));
        if (observed === null) return;
        const next = observed.canRetry
          ? select(readCandidates().filter(({ tier }) => tier > current.candidate.tier))
          : undefined;
        onFailure?.(current.candidate, {
          ...observed,
          canRetry: next !== undefined,
          attempt: number,
        });
        if (next === undefined) return;
        const retry = await launch(next, transcript, current.attempt);
        if (retry === null) return;
        current = { candidate: next, attempt: retry };
      }
    })();
    return { candidate, settled };
  };
  return { select, start };
}
