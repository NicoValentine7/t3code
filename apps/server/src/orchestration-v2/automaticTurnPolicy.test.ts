import { assert, describe, it } from "vite-plus/test";
import {
  ChatAttachmentId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2Run,
  type SelectProviderOptionDescriptor,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  autoFreshRolloverWindow,
  reachesAutoFreshRolloverSize,
  resolveAutoGearModelSelection,
} from "./automaticTurnPolicy.ts";

const threadId = ThreadId.make("thread:automatic-policy");
const instanceId = ProviderInstanceId.make("antigravity");
const time = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const user = {
  text: "Please continue the investigation",
  createdBy: "user",
  attachments: [],
} as const;
const delegatedCompletion = {
  parentRunId: RunId.make("parent-run"),
  generation: 1,
  taskIds: [NodeId.make("task")],
};
const notification = {
  source: { kind: "system" },
  outcome: "updated",
  summary: "Woke up",
} as const;
const schedule = { scheduledTaskId: ScheduledTaskId.make("schedule") };

function run(ordinal: number, extra?: Partial<OrchestrationV2Run>): OrchestrationV2Run {
  return {
    id: RunId.make(`run:${ordinal}`),
    ordinal,
    threadId,
    status: "completed",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "model" },
    providerThreadId: null,
    userMessageId: MessageId.make(`message:${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    queuePosition: null,
    requestedAt: time,
    startedAt: time,
    completedAt: time,
    checkpointId: null,
    contextHandoffId: null,
    ...extra,
  };
}

const rolloverInput = {
  projection: {
    thread: {
      lineage: { parentThreadId: null, rootThreadId: threadId, relationshipToParent: null },
    },
    runs: Array.from({ length: 18 }, (_, index) => run(index + 1)),
    runtimeRequests: [],
    providerThreads: [],
    subagents: [],
    turnItems: [],
  },
  message: user,
  freshContext: false,
} satisfies Parameters<typeof autoFreshRolloverWindow>[0];

describe("automatic context rollover", () => {
  it("counts completed runs since the boundary and also covers eligible failed runs", () => {
    const window = autoFreshRolloverWindow(rolloverInput);
    assert.equal(window?.previousBoundary, 0);
    assert.isTrue(window?.reachedRunLimit);
    const afterClear = autoFreshRolloverWindow({
      ...rolloverInput,
      projection: {
        ...rolloverInput.projection,
        runs: [
          run(1),
          run(2, { freshContext: true }),
          ...rolloverInput.projection.runs.slice(2),
          run(19, { status: "failed" }),
          run(20, { status: "queued" }),
          run(21, { status: "cancelled", startedAt: null }),
        ],
      },
    });
    assert.equal(afterClear?.previousBoundary, 2);
    assert.isFalse(afterClear?.reachedRunLimit);
    assert.deepEqual(
      afterClear?.coveredRuns.map(({ ordinal }) => ordinal),
      Array.from({ length: 18 }, (_, i) => i + 2),
    );
    assert.notInclude(afterClear?.turnItemRunIds, null);
  });

  it("includes the JSON characters of every turn item, with an inclusive 180,000-character limit", () => {
    const items = [{ text: "日本語😀" }, { text: "" }];
    const filler = 180_000 - JSON.stringify(items).length;
    assert.isFalse(reachesAutoFreshRolloverSize([items[0]!, { text: "x".repeat(filler - 1) }]));
    assert.isTrue(reachesAutoFreshRolloverSize([items[0]!, { text: "x".repeat(filler) }]));
  });

  it("excludes relay, scheduled, fresh, and child turns and protects live work", () => {
    for (const extra of [{ delegatedCompletion }, { notification }, schedule, { text: "/goal" }]) {
      assert.isUndefined(
        autoFreshRolloverWindow({ ...rolloverInput, message: { ...user, ...extra } }),
      );
    }
    assert.isUndefined(autoFreshRolloverWindow({ ...rolloverInput, freshContext: true }));
    for (const change of [
      { runtimeRequests: [{ status: "pending" }] },
      { subagents: [{ status: "running" }] },
      {
        providerThreads: [{ pendingBackgroundTasks: [{ kind: "command", taskId: "background" }] }],
      },
      { runs: [...rolloverInput.projection.runs, run(19, { status: "waiting" })] },
      {
        thread: {
          lineage: {
            ...rolloverInput.projection.thread.lineage,
            parentThreadId: ThreadId.make("parent"),
          },
        },
      },
    ] as const) {
      assert.isUndefined(
        autoFreshRolloverWindow({
          ...rolloverInput,
          projection: { ...rolloverInput.projection, ...change },
        }),
      );
    }
  });
});

describe("run-scoped effort", () => {
  it.each(["thought_level", "effort", "reasoningEffort"])(
    "adjusts only %s for eligible turns",
    (id) => {
      const high: ModelSelection = {
        instanceId,
        model: "model",
        options: [
          { id: "unrelated", value: true },
          { id, value: "high" },
        ],
      };
      const descriptor: SelectProviderOptionDescriptor = {
        id,
        label: "Effort",
        type: "select",
        options: ["low", "medium", "high"].map((value) => ({ id: value, label: value })),
      };
      const gear = (
        message: Parameters<typeof resolveAutoGearModelSelection>[0]["message"],
        descriptors = [descriptor],
      ) => resolveAutoGearModelSelection({ modelSelection: high, message, descriptors });
      for (const meta of [{ delegatedCompletion }, { notification }]) {
        assert.deepEqual(gear({ ...user, ...meta }).options, [
          { id: "unrelated", value: true },
          { id, value: "low" },
        ]);
        assert.strictEqual(gear(user), high);
      }
      for (const text of ["進めて", "  OK！ ", "ありがとう", "進捗を教えて"]) {
        assert.equal(gear({ ...user, text }).options?.at(-1)?.value, "medium");
      }
      for (const text of [
        "なんで？",
        "設計して",
        "エラーが出る",
        "ok?",
        "了解\n",
        "バグ直して",
        "x".repeat(37),
      ]) {
        assert.strictEqual(gear({ ...user, text }), high);
      }
      assert.strictEqual(gear({ ...user, text: "了解", ...schedule }), high);
      assert.strictEqual(
        gear({
          ...user,
          text: "了解",
          attachments: [
            {
              type: "image",
              id: ChatAttachmentId.make("attachment"),
              name: "screenshot.png",
              mimeType: "image/png",
              sizeBytes: 1,
            },
          ],
        }),
        high,
      );
      assert.strictEqual(
        gear({ ...user, text: "了解", context: { version: 1, records: [] } }),
        high,
      );
      assert.strictEqual(gear({ ...user, text: "了解" }, []), high);
      assert.strictEqual(
        gear({ ...user, delegatedCompletion }, [
          { ...descriptor, options: [{ id: "medium", label: "Medium" }] },
        ]),
        high,
      );
      assert.strictEqual(
        gear({ ...user, text: "了解" }, [
          { ...descriptor, options: [{ id: "high", label: "High" }] },
        ]),
        high,
      );
    },
  );
  it("leaves an implicit ACP effort intact so the adapter has no changed session default to restore", () => {
    const modelSelection = { instanceId, model: "model" };
    assert.strictEqual(
      resolveAutoGearModelSelection({
        modelSelection,
        message: { ...user, delegatedCompletion },
        descriptors: [
          {
            id: "thought_level",
            label: "Thought level",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
        ],
      }),
      modelSelection,
    );
  });
});
