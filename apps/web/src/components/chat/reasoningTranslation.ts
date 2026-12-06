import { useAtomValue } from "@effect/atom-react";
import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { reasoningNeedsJapaneseTranslation } from "@t3tools/shared/textDirection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { use } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";

const translateReasoning = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:reasoning:translate",
  tag: WS_METHODS.serverTranslateReasoning,
});

const translationQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:reasoning:translation",
  staleTimeMs: Number.POSITIVE_INFINITY,
  idleTtlMs: 60_000,
  execute: (input: Parameters<typeof translateReasoning.run>[1]) =>
    AtomRegistry.AtomRegistry.pipe(
      Effect.flatMap((registry) => translateReasoning.run(registry, input)),
    ),
});

export function useReasoningTranslation(entry: TimelineWorkEntry, enabled: boolean) {
  const { threadRef, turnItemSource } = use(TimelineRowCtx);
  const projected = entry.projectedItem;
  const item = projected?.item;
  const source = entry.detail ?? "";
  const eligible =
    enabled &&
    turnItemSource === undefined &&
    threadRef !== null &&
    projected !== undefined &&
    item?.type === "reasoning" &&
    !item.streaming &&
    entry.toolLifecycleStatus !== "inProgress" &&
    reasoningNeedsJapaneseTranslation(source);
  const mayTranslate = useAtomValue(
    translateReasoning.permissionAtom(eligible ? threadRef.environmentId : null),
  );
  const query = useEnvironmentQuery(
    eligible && mayTranslate
      ? translationQuery({
          environmentId: threadRef.environmentId,
          input: {
            environmentId: threadRef.environmentId,
            input: {
              threadId: projected.sourceThreadId,
              itemId: projected.sourceItemId,
              revision: DateTime.formatIso(item.updatedAt),
            },
          },
        })
      : null,
  );
  return { ...query, error: eligible && mayTranslate ? query.error : null };
}
