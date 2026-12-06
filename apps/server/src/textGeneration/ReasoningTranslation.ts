import { TextGenerationError, type ThreadId, type TurnItemId } from "@t3tools/contracts";
import { reasoningNeedsJapaneseTranslation } from "@t3tools/shared/textDirection";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "./TextGeneration.ts";

export class ReasoningTranslation extends Context.Service<
  ReasoningTranslation,
  {
    readonly translate: (input: {
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
      readonly revision: string;
    }) => Effect.Effect<{ readonly translation: string | null }, TextGenerationError>;
  }
>()("t3/textGeneration/ReasoningTranslation") {}

const translationError = (detail: string) =>
  new TextGenerationError({ operation: "translateReasoning", detail });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const generation = yield* TextGeneration.TextGeneration;
  const config = yield* ServerConfig.ServerConfig;
  const permits = yield* Semaphore.make(2);
  const translations = yield* Cache.makeWith(
    (text: string) =>
      permits
        .withPermits(1)(
          Effect.gen(function* () {
            const { textGenerationModelSelection } = yield* settings.getSettings;
            const result = yield* generation.translateReasoning({
              text,
              cwd: config.stateDir,
              modelSelection: textGenerationModelSelection,
            });
            const translation = result.translation.trim();
            if (!/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(translation)) {
              return yield* translationError("The model did not return a Japanese translation.");
            }
            return translation;
          }),
        )
        .pipe(
          Effect.timeout("20 seconds"),
          Effect.mapError(() => translationError("Japanese translation is unavailable.")),
          Effect.tapError(() =>
            Effect.logWarning("Reasoning translation unavailable", {
              operation: "translateReasoning",
              retryable: true,
              automaticRetries: 0,
            }),
          ),
        ),
    {
      capacity: 256,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  const translate = Effect.fn("ReasoningTranslation.translate")(function* (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
    readonly revision: string;
  }) {
    const { item } = yield* threads
      .getTurnItem(input)
      .pipe(Effect.mapError(() => translationError("Could not read the reasoning item.")));
    if (
      item?.type !== "reasoning" ||
      item.streaming ||
      DateTime.formatIso(item.updatedAt) !== input.revision ||
      !reasoningNeedsJapaneseTranslation(item.text)
    ) {
      return { translation: null };
    }
    return { translation: yield* Cache.get(translations, item.text) };
  });

  return ReasoningTranslation.of({ translate });
});

export const layer = Layer.effect(ReasoningTranslation, make);
