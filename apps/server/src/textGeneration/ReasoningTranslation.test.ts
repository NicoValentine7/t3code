import { NodeServices } from "@effect/platform-node";
import { describe, expect, it, vi } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ReasoningTranslation from "./ReasoningTranslation.ts";
import * as TextGeneration from "./TextGeneration.ts";

const threadId = ThreadId.make("thread");
const updatedAt = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const revision = DateTime.formatIso(updatedAt);

function reasoning(id: string, text: string, streaming = false): OrchestrationV2TurnItem {
  return {
    type: "reasoning",
    id: TurnItemId.make(id),
    threadId,
    ordinal: 0,
    title: null,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    startedAt: updatedAt,
    completedAt: streaming ? null : updatedAt,
    updatedAt,
    text,
    streaming,
    status: streaming ? "running" : "completed",
  };
}

describe("ReasoningTranslation", () => {
  it.effect(
    "deduplicates identical settled reasoning and skips Japanese, live and stale entries",
    () => {
      const english = "Check the settings before changing the code.";
      const japanese = "コードを変更する前に設定を確認する。";
      const items = [
        reasoning("first", english),
        reasoning("duplicate", english),
        reasoning("japanese", "Git の設定を確認します。"),
        reasoning("live", "Still working on the task.", true),
        reasoning("stale", "An older revision of the reasoning."),
      ];
      const translateReasoning = vi.fn(() => Effect.succeed({ translation: japanese }));
      const dependencies = Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTurnItem: ({ itemId }) =>
            Effect.succeed({ item: items.find((item) => item.id === itemId) ?? null }),
        }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-reasoning-test-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(TextGeneration.TextGeneration)({ translateReasoning }),
      );

      return Effect.gen(function* () {
        const service = yield* ReasoningTranslation.ReasoningTranslation;
        const results = yield* Effect.forEach(
          items,
          ({ id }) =>
            service.translate({ threadId, itemId: id, revision: id === "stale" ? "_" : revision }),
          { concurrency: "unbounded" },
        );
        expect(results.map((result) => result.translation)).toEqual([
          japanese,
          japanese,
          null,
          null,
          null,
        ]);
        expect(translateReasoning).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            text: english,
            modelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
          }),
        );
      }).pipe(Effect.provide(ReasoningTranslation.layer.pipe(Layer.provide(dependencies))));
    },
  );
});
