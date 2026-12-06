import {
  isOrchestrationV2WorkActive,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ProviderOptionDescriptor,
} from "@t3tools/contracts";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";

import { isActiveRun } from "./CommandPolicy.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";

export const AUTO_ROLLOVER_RUN_LIMIT = 18;
export const AUTO_ROLLOVER_CHAR_LIMIT = 180_000;

type TurnMessage = Pick<
  OrchestrationV2ConversationMessage,
  "attachments" | "createdBy" | "delegatedCompletion" | "notification" | "scheduledTaskId" | "text"
>;

type RolloverProjection = Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems"> & {
  readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "lineage">;
  readonly subagents: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["subagents"][number], "status">
  >;
  readonly runtimeRequests: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["runtimeRequests"][number], "status">
  >;
  readonly providerThreads: ReadonlyArray<
    Pick<
      OrchestrationV2ThreadProjection["providerThreads"][number],
      "pendingBackgroundTasks" | "goal"
    >
  >;
};

export function isHandoffSourceRun(run: OrchestrationV2Run): boolean {
  return (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "interrupted" ||
    // A queued request cancelled before it started never reached any provider.
    (run.status === "cancelled" && run.startedAt !== null)
  );
}

export function autoFreshRolloverWindow(input: {
  readonly projection: RolloverProjection;
  readonly message: TurnMessage;
  readonly freshContext: boolean;
}) {
  const { projection, message } = input;
  if (
    input.freshContext ||
    message.createdBy !== "user" ||
    message.delegatedCompletion !== undefined ||
    message.notification !== undefined ||
    message.scheduledTaskId !== undefined ||
    isSlashCommand(message) ||
    projection.thread.lineage.parentThreadId !== null ||
    projection.runs.some(isActiveRun) ||
    projection.runtimeRequests.some((request) => request.status === "pending") ||
    projection.subagents.some((task) => isOrchestrationV2WorkActive(task.status)) ||
    projection.providerThreads.some(
      (thread) =>
        (thread.pendingBackgroundTasks?.length ?? 0) > 0 || thread.goal?.status === "active",
    )
  ) {
    return undefined;
  }

  const previousBoundary = contextBoundaryOrdinal(projection);
  const runs = projection.runs.filter((run) => run.ordinal >= previousBoundary);
  const coveredRuns = runs.filter(isHandoffSourceRun);
  if (coveredRuns.length === 0) return undefined;

  return {
    previousBoundary,
    coveredRuns,
    turnItemRunIds: [...runs.map((run) => run.id), ...(previousBoundary === 0 ? [null] : [])],
    reachedRunLimit:
      coveredRuns.filter((run) => run.status === "completed").length >= AUTO_ROLLOVER_RUN_LIMIT,
  };
}

export function reachesAutoFreshRolloverSize(turnItems: ReadonlyArray<object>): boolean {
  let serializedChars = 2;
  for (let index = 0; index < turnItems.length; index++) {
    serializedChars += JSON.stringify(turnItems[index]).length + (index === 0 ? 0 : 1);
    if (serializedChars >= AUTO_ROLLOVER_CHAR_LIMIT) return true;
  }
  return false;
}

type AutoGearMessage = TurnMessage & Pick<OrchestrationV2ConversationMessage, "context">;

const shortUserReplies = new Set([
  "進めて",
  "了解",
  "了解です",
  "おけ",
  "おっけー",
  "ok",
  "okay",
  "ありがとう",
  "ありがとうございます",
  "いいよ",
  "そのままやって",
  "そのまま進めて",
  "進捗",
  "進捗教えて",
  "進捗を教えて",
]);

const reasoningOptionIds = ["thought_level", "effort", "reasoningEffort"];
const adjustableHighEfforts = ["high", "xhigh", "max"];

export function autoGearTurnKind(message: AutoGearMessage): "relay" | "short_reply" | undefined {
  if (message.delegatedCompletion !== undefined || message.notification !== undefined) {
    return "relay";
  }
  if (
    message.createdBy === "user" &&
    message.scheduledTaskId === undefined &&
    message.attachments.length === 0 &&
    message.context === undefined &&
    message.text.length <= 36 &&
    !/[\r\n\u2028\u2029]/u.test(message.text) &&
    shortUserReplies.has(
      message.text
        .trim()
        .toLowerCase()
        .replace(/[。！!]$/u, ""),
    )
  ) {
    return "short_reply";
  }
  return undefined;
}

export function resolveAutoGearModelSelection(input: {
  readonly modelSelection: ModelSelection;
  readonly message: AutoGearMessage;
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
}): ModelSelection {
  const { modelSelection, descriptors } = input;
  const kind = autoGearTurnKind(input.message);
  if (kind === undefined) return modelSelection;

  const descriptor = descriptors.find(
    (candidate) => candidate.type === "select" && reasoningOptionIds.includes(candidate.id),
  );
  if (descriptor?.type !== "select") return modelSelection;

  const options = modelSelection.options ?? [];
  const selected = options.find((option) => option.id === descriptor.id)?.value;
  // ACP options live on the native session. Without an explicit baseline the next turn cannot
  // restore the user's choice, so do not change an implicit thought level.
  if (selected === undefined && descriptor.id === "thought_level") return modelSelection;
  const current = selected ?? descriptor.options.find((option) => option.isDefault)?.id;
  if (
    kind === "short_reply" &&
    (typeof current !== "string" || !adjustableHighEfforts.includes(current))
  ) {
    return modelSelection;
  }
  const available = new Set(descriptor.options.map((option) => option.id));
  const next =
    kind === "short_reply" && available.has("medium")
      ? "medium"
      : available.has("low")
        ? "low"
        : undefined;
  if (next === undefined || next === current) return modelSelection;

  return {
    ...modelSelection,
    options:
      selected === undefined
        ? [...options, { id: descriptor.id, value: next }]
        : options.map((option) =>
            option.id === descriptor.id ? { ...option, value: next } : option,
          ),
  };
}
