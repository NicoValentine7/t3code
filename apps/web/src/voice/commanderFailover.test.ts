import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  COMPANY_COMMANDER_ENVIRONMENT,
  commanderFailure,
  createCommanderFailover,
  observeCommanderRun,
  resolveCommanderCandidates,
  type CommanderCandidate,
} from "./commanderFailover";

const local = EnvironmentId.make("local");
const company = COMPANY_COMMANDER_ENVIRONMENT;
const peer = EnvironmentId.make("other-peer");

function provider(driver: string, ...models: string[]): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(`${driver}-account`),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-06T00:00:00.000Z",
    models: models.map((model) => ({
      slug: model,
      name: model,
      isCustom: false,
      capabilities: null,
    })),
    skills: [],
    slashCommands: [],
  };
}

const antigravity = provider("antigravity", "gemini-4-carbon", "claude-opus-5-5");
const antigravityWithSonnet = provider(
  "antigravity",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "gemini-4-carbon",
);
const sol = provider("codex", "gpt-6.2-sol");
const sonnet = provider("claudeAgent", "claude-sonnet-5-5");
const companyClaude = provider("claudeAgent", "claude-opus-5-5", "claude-sonnet-5-5");
const now = 1_800_000_000_000;
const quota = {
  class: "usage_limit",
  code: "RESOURCE_EXHAUSTED",
  message: "Quota",
  retryable: true,
} as const;

function candidates(
  providers: readonly ServerProvider[] = [sol, antigravity],
  companyProvider: ServerProvider = sonnet,
) {
  return resolveCommanderCandidates(
    {
      environmentId: local,
      providers,
      remote: [
        { environmentId: peer, providers: [companyClaude] },
        { environmentId: company, providers: [companyProvider] },
      ],
    },
    now,
  );
}

describe("voice commander", () => {
  it("uses the requested models and options in priority order, on their actual provider instances", () => {
    expect(
      candidates([sol, companyClaude, antigravityWithSonnet], companyClaude).map(
        ({ environmentId, selection }) => [environmentId, selection],
      ),
    ).toEqual([
      [
        local,
        {
          instanceId: antigravity.instanceId,
          model: "gemini-4-carbon",
          options: [{ id: "thought_level", value: "low" }],
        },
      ],
      [
        local,
        {
          instanceId: antigravity.instanceId,
          model: "claude-opus-5-5",
          options: [{ id: "thought_level", value: "low" }],
        },
      ],
      [
        local,
        {
          instanceId: antigravity.instanceId,
          model: "claude-sonnet-5-5",
          options: [{ id: "thought_level", value: "low" }],
        },
      ],
      [
        company,
        {
          instanceId: sonnet.instanceId,
          model: "claude-sonnet-5-5",
          options: [{ id: "effort", value: "low" }],
        },
      ],
      [
        company,
        {
          instanceId: companyClaude.instanceId,
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "low" }],
        },
      ],
    ]);
  });

  it("skips an exhausted model and a signed-out account", () => {
    const exhausted: ServerProvider = {
      ...antigravity,
      usageLimits: {
        checkedAt: antigravity.checkedAt,
        windows: [
          { id: "gemini-carbon-primary", label: "Carbon", kind: "session", usedPercent: 100 },
        ],
      },
    };
    expect(candidates([exhausted]).map(({ selection }) => selection.model)).toEqual([
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(candidates([{ ...antigravity, auth: { status: "unauthenticated" } }])).toEqual(
      candidates([]),
    );
  });

  it("retries Carbon quota failures on the same Antigravity instance before the company PC", async () => {
    const router = createCommanderFailover(() => now);
    const readCandidates = () => candidates();
    const launch = vi.fn(async (candidate: CommanderCandidate, text: string) => ({
      candidate,
      text,
    }));
    const observe = vi
      .fn()
      .mockResolvedValueOnce({
        failure: { ...quota, class: "provider_error", code: "429" },
        canRetry: true,
      })
      .mockResolvedValueOnce({ failure: quota, canRetry: true })
      .mockResolvedValueOnce(null);
    const transcript = "最初の発話をそのまま送って";
    const attempt = await router.start({ transcript, readCandidates, launch, observe });
    expect(attempt?.candidate.selection.model).toBe("gemini-4-carbon");
    await attempt?.settled;
    expect(launch.mock.calls.map(([candidate, text]) => [candidate.selection.model, text])).toEqual(
      [
        ["gemini-4-carbon", transcript],
        ["claude-opus-5-5", transcript],
        ["claude-sonnet-5-5", transcript],
      ],
    );
    expect(
      launch.mock.calls.map(([{ environmentId, selection }]) => [
        environmentId,
        selection.instanceId,
      ]),
    ).toEqual([
      [local, antigravity.instanceId],
      [local, antigravity.instanceId],
      [company, sonnet.instanceId],
    ]);
    expect(router.select(readCandidates())?.environmentId).toBe(company);
  });

  it("does not retry an uncertain launch or a failed run that has already done work", async () => {
    const router = createCommanderFailover(() => now);
    const readCandidates = () => candidates();
    const error = new Error("Response lost");
    const launch = vi.fn(async () => ({ candidate: candidates()[0]! }));
    const observe = vi.fn(async () => ({ failure: quota, canRetry: false }));
    const uncertainLaunch = vi.fn(async () => {
      throw error;
    });
    await expect(
      router.start({ transcript: "hello", readCandidates, launch: uncertainLaunch, observe }),
    ).rejects.toThrow(error);
    expect(uncertainLaunch).toHaveBeenCalledTimes(1);
    expect(observe).not.toHaveBeenCalled();
    const attempt = await router.start({ transcript: "hello", readCandidates, launch, observe });
    await attempt?.settled;
    expect(launch).toHaveBeenCalledTimes(1);
    expect(router.select(readCandidates())?.selection.model).toBe("claude-opus-5-5");
  });

  it("restores a model after its quota resets while other models remain available", async () => {
    let time = now;
    const router = createCommanderFailover(() => time);
    const readCandidates = () => candidates();
    const launch = vi.fn(async (candidate: CommanderCandidate) => ({ candidate }));
    const observe = vi
      .fn()
      .mockResolvedValueOnce({
        failure: { ...quota, resetAt: new Date(now + 60_000).toISOString() },
        canRetry: true,
      })
      .mockResolvedValueOnce(null);
    const attempt = await router.start({ transcript: "hello", readCandidates, launch, observe });
    await attempt?.settled;
    expect(router.select(readCandidates())?.selection.model).toBe("claude-opus-5-5");
    time = now + 60_000;
    expect(router.select(readCandidates())?.selection.model).toBe("gemini-4-carbon");
  });

  it("skips every model on an Antigravity instance after an authentication failure", async () => {
    const router = createCommanderFailover(() => now);
    const readCandidates = () => candidates([antigravityWithSonnet]);
    const launch = vi.fn(async (candidate: CommanderCandidate) => ({ candidate }));
    const observe = vi
      .fn()
      .mockResolvedValueOnce({
        failure: { ...quota, class: "provider_error", code: "UNAUTHENTICATED" },
        canRetry: true,
      })
      .mockResolvedValueOnce(null);
    const attempt = await router.start({ transcript: "hello", readCandidates, launch, observe });
    await attempt?.settled;
    expect(launch.mock.calls.map(([{ environmentId }]) => environmentId)).toEqual([local, company]);
    expect(router.select(readCandidates())?.environmentId).toBe(company);
  });

  it("recognizes authentication and rate limit failures without mistaking a permission denial for login", () => {
    expect(
      commanderFailure({
        ...quota,
        class: "provider_error",
        code: null,
        message: "401 Unauthorized",
      }),
    ).toBe("authentication");
    expect(
      commanderFailure({ ...quota, class: "provider_error", code: "RESOURCE_EXHAUSTED" }),
    ).toBe("quota");
    expect(
      commanderFailure({
        ...quota,
        class: "permission_error",
        code: null,
        message: "Project permission denied",
      }),
    ).toBeNull();
  });
});

describe("startup failure observation", () => {
  const timestamp = DateTime.makeUnsafe("2026-12-06T00:00:00.000Z");
  const run: OrchestrationV2Run = {
    id: RunId.make("run"),
    threadId: ThreadId.make("thread"),
    ordinal: 1,
    providerInstanceId: antigravity.instanceId,
    modelSelection: { instanceId: antigravity.instanceId, model: "gemini-4-carbon" },
    providerThreadId: null,
    userMessageId: MessageId.make("transcript"),
    rootNodeId: NodeId.make("root"),
    activeAttemptId: null,
    status: "failed",
    requestedAt: timestamp,
    startedAt: timestamp,
    completedAt: timestamp,
    checkpointId: null,
    contextHandoffId: null,
  };
  const error: OrchestrationV2TurnItem = {
    type: "error",
    id: TurnItemId.make("failure"),
    threadId: run.threadId,
    runId: run.id,
    nodeId: run.rootNodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "failed",
    title: null,
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
    failure: quota,
  };
  const projection = {
    runs: [run],
    turnItems: [error],
    messages: [],
    runtimeRequests: [],
    subagents: [],
    thread: {},
  };

  it("waits for a terminal failure from the run for this exact transcript", () => {
    expect(observeCommanderRun(projection, MessageId.make("different-message"))).toBe("pending");
    expect(
      observeCommanderRun(
        { ...projection, runs: [{ ...run, status: "running" }] },
        run.userMessageId,
      ),
    ).toBe("pending");
    expect(observeCommanderRun(projection, run.userMessageId)).toEqual({
      failure: quota,
      canRetry: true,
    });
  });

  it("refuses to replay a failed run that started a tool or has a subsequent message", () => {
    const tool = { runId: run.id, type: "dynamic_tool" as const };
    expect(
      observeCommanderRun({ ...projection, messages: [{ role: "assistant" }] }, run.userMessageId),
    ).toEqual({ failure: quota, canRetry: false });
    expect(
      observeCommanderRun({ ...projection, turnItems: [error, tool] }, run.userMessageId),
    ).toEqual({ failure: quota, canRetry: false });
    expect(
      observeCommanderRun(
        {
          ...projection,
          runs: [
            run,
            { ...run, id: RunId.make("follow-up"), userMessageId: MessageId.make("follow-up") },
          ],
        },
        run.userMessageId,
      ),
    ).toEqual({ failure: quota, canRetry: false });
  });
});
