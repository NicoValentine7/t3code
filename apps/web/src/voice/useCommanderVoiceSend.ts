import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type MessageId,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type RuntimeMode,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { evaluateProviderQuota } from "@t3tools/shared/usageLimits";
import { useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { useClientSettings } from "../hooks/useSettings";
import { useScratchProject } from "../hooks/useScratchProject";
import { useStableCallback } from "../hooks/useStableCallback";
import { m } from "../i18n/messages";
import { newMessageId, newThreadId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { readEnvironmentScope } from "../state/session";
import { environmentThreadStateAtom } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { ensureWorktreeLayoutApproved } from "../worktreeLayoutApproval";
import {
  COMPANY_COMMANDER_ENVIRONMENT,
  createCommanderFailover,
  observeCommanderRun,
  resolveCommanderCandidates,
  type CommanderCandidate,
  type CommanderFailureObservation,
} from "./commanderFailover";

const launchCommander = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice-commander:launch-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});

const commander = createCommanderFailover();
const STARTUP_OBSERVATION_MS = 90_000;

export interface CommanderVoiceAttempt {
  readonly ref: ScopedThreadRef;
  readonly messageId: MessageId;
  readonly project: EnvironmentProject;
}

interface CommanderVoiceRequest {
  readonly originId?: EnvironmentId;
  readonly duringRest?: boolean;
  readonly project?: EnvironmentProject;
  readonly runtimeMode?: RuntimeMode;
  readonly workspace?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly localLaunch?: (
    candidate: CommanderCandidate,
    transcript: string,
  ) => Promise<CommanderVoiceAttempt | null>;
  readonly canLaunch?: () => boolean;
}

function readLiveProjection(ref: ScopedThreadRef) {
  const state = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentThreadStateAtom(ref.environmentId, ref.threadId)),
    () => null,
  );
  return state?.status === "live" && Option.isNone(state.error)
    ? Option.getOrNull(state.data)
    : null;
}

function waitForCommanderFailure(attempt: CommanderVoiceAttempt) {
  const { ref, messageId } = attempt;
  const atom = environmentThreadStateAtom(ref.environmentId, ref.threadId);
  return new Promise<CommanderFailureObservation | null>((resolve) => {
    const finish = (result: CommanderFailureObservation | null) => {
      clearTimeout(timeout);
      unsubscribe();
      resolve(result);
    };
    const check = () => {
      const state = AsyncResult.getOrElse(appAtomRegistry.get(atom), () => null);
      if (state?.status === "deleted" || (state && Option.isSome(state.error))) {
        finish(null);
        return;
      }
      const projection = readLiveProjection(ref);
      if (projection === null) return;
      const outcome = observeCommanderRun(projection, messageId);
      if (outcome !== "pending") finish(outcome);
    };
    const timeout = setTimeout(() => finish(null), STARTUP_OBSERVATION_MS);
    const unsubscribe = appAtomRegistry.subscribe(atom, check);
    check();
  });
}

function retryWorkspace(
  attempt: CommanderVoiceAttempt,
): OrchestrationV2ThreadLaunchWorkspaceStrategy {
  const thread = readLiveProjection(attempt.ref)?.thread;
  const branch = thread?.branch ?? undefined;
  return thread?.worktreePath
    ? {
        type: "existing_worktree",
        worktreePath: thread.worktreePath,
        ...(branch ? { branch } : {}),
      }
    : { type: "root", ...(branch ? { branch } : {}) };
}

/** Start a voice thread from the home screen or supply the draft's normal send path in ChatView. */
export function useCommanderVoiceSend(originId: EnvironmentId | null = null) {
  const localId = useAtomValue(localEnvironmentIdAtom);
  const environmentId = originId ?? localId;
  const router = useRouter();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const { openScratchProject } = useScratchProject();
  const launch = useOrchestrationCommand(launchCommander, { reportFailure: false });

  const send = async (transcript: string, request: CommanderVoiceRequest = {}) => {
    const sourceId = request.project?.environmentId ?? request.originId ?? environmentId;
    if (sourceId === null || transcript.trim() === "")
      return m(msg("Voice input is not ready on this screen"));
    const startPath = router.state.location.pathname;
    let project = request.project ?? null;
    const destinations = new Map<EnvironmentId, EnvironmentProject | null>();

    const projectOn = (id: EnvironmentId, scratchRoot: string | null) => {
      if (project?.environmentId === id && project.archivedAt == null) return project;
      if (
        project === null ||
        isScratchProject(
          project,
          readEnvironment(project.environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
        )
      ) {
        return scratchRoot === null
          ? undefined
          : (readProjects().find(
              (p) => p.environmentId === id && isScratchProject(p, scratchRoot),
            ) ?? null);
      }
      const key = deriveLogicalProjectKeyFromSettings(project, grouping);
      return readProjects().find(
        (p) =>
          p.environmentId === id &&
          p.archivedAt == null &&
          deriveLogicalProjectKeyFromSettings(p, grouping) === key,
      );
    };
    const environment = (id: EnvironmentId) => {
      const current = readEnvironment(id);
      const config = current?.serverConfig;
      if (
        current?.connection.phase !== "connected" ||
        !config ||
        !readEnvironmentScope(id, AuthOrchestrationOperateScope)
      )
        return null;
      if (id !== sourceId && request.workspace?.type === "existing_worktree") return null;
      const destination = projectOn(
        id,
        availableScratchWorkspaceRoot(current.connection.phase, config),
      );
      if (destination === undefined) return null;
      destinations.set(id, destination);
      const cwd =
        id === sourceId && request.workspace?.type === "existing_worktree"
          ? request.workspace.worktreePath
          : destination?.workspaceRoot;
      const providers = resolveProvidersForCwd(readEnvironmentProviders(id) ?? [], cwd).filter(
        ({ instanceId }) =>
          destination === null ||
          resolveProjectProviderInstanceEnabled(config.settings, destination.id, instanceId),
      );
      return { environmentId: id, providers };
    };
    const readCandidates = () => {
      destinations.clear();
      const source = environment(sourceId);
      const company = environment(COMPANY_COMMANDER_ENVIRONMENT);
      return resolveCommanderCandidates(
        {
          environmentId: sourceId,
          providers: source?.providers ?? [],
          remote: company ? [company] : [],
        },
        Date.now(),
      );
    };

    const canLaunch = () =>
      router.state.location.pathname === startPath && request.canLaunch?.() !== false;
    const sendAttempt = async (
      candidate: CommanderCandidate,
      text: string,
      previous: CommanderVoiceAttempt | null,
    ): Promise<CommanderVoiceAttempt | null> => {
      const id = candidate.environmentId;
      if (previous === null && !canLaunch()) return null;
      if (previous === null && id === sourceId && request.localLaunch) {
        const attempt = await request.localLaunch(candidate, text);
        if (attempt !== null) project = attempt.project;
        return attempt;
      }

      const target = destinations.get(id) ?? (await openScratchProject(id));
      if (!target) throw new Error(m(msg("Choose a project first")));
      const workspace =
        previous?.ref.environmentId === id
          ? retryWorkspace(previous)
          : (request.workspace ?? { type: "root" });
      if (workspace.type === "worktree") {
        const approval = await ensureWorktreeLayoutApproved({
          environmentId: id,
          projectId: target.id,
          projectTitle: target.title,
        });
        if (approval.status === "cancelled") return null;
        if (approval.status === "blocked") throw new Error(approval.message);
      }
      if (previous === null && !canLaunch()) return null;
      if (previous !== null) {
        const projection = readLiveProjection(previous.ref);
        const outcome = projection && observeCommanderRun(projection, previous.messageId);
        if (!outcome || outcome === "pending" || !outcome.canRetry) return null;
      }

      const threadId = newThreadId();
      const messageId = newMessageId();
      const result = await launch({
        environmentId: id,
        input: {
          commandId: CommandId.make(randomUUID()),
          creationSource: "web",
          projectId: target.id,
          threadId,
          title: Array.from(text.trim()).slice(0, 80).join("").trim(),
          modelSelection: candidate.selection,
          runtimeMode: request.runtimeMode ?? "approval-required",
          interactionMode: "default",
          workspaceStrategy: workspace,
          initialMessage: {
            messageId,
            text: request.duringRest
              ? // oxlint-disable-next-line t3code/no-untranslated-copy -- Matches the voice inbox instruction sent to the agent.
                `Nagi の休息中の音声依頼です。本人が休息の解除を依頼している場合は、ローカルで \`~/.local/bin/nagi-mode active\` を実行してください。\n以下が本人の発話です。\n\n${text}`
              : text,
            attachments: [],
          },
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      const ref = scopeThreadRef(id, result.value.threadId);
      project = target;
      if (request.duringRest) return { ref, messageId, project: target };

      const to = "/$environmentId/$threadId";
      const params = buildThreadRouteParams(ref);
      const previousPath =
        previous === null
          ? startPath
          : router.buildLocation({ to, params: buildThreadRouteParams(previous.ref) }).pathname;
      if ([startPath, previousPath].includes(router.state.location.pathname)) {
        void router
          .navigate({ to, params, replace: router.state.location.pathname === startPath })
          .catch(() => {
            toastManager.add({ type: "error", title: m(msg("Could not open a thread")) });
          });
      }
      return { ref, messageId, project: target };
    };

    let attempts = 0;
    try {
      const result = await commander.start({
        transcript,
        readCandidates,
        launch: async (candidate, text, previous) => {
          attempts += 1;
          const attemptNumber = attempts;
          const startedAt = performance.now();
          const attempt = await sendAttempt(candidate, text, previous);
          console.info("[voice-commander]", {
            provider: candidate.provider.driver,
            model: candidate.selection.model,
            attempt: attemptNumber,
            accepted: attempt !== null,
            ...evaluateProviderQuota(candidate.provider, Date.now(), candidate.selection.model),
            elapsedMs: Math.round(performance.now() - startedAt),
          });
          return attempt;
        },
        observe: waitForCommanderFailure,
        onFailure: (candidate, outcome) => {
          console.info("[voice-commander]", {
            provider: candidate.provider.driver,
            model: candidate.selection.model,
            ...outcome,
          });
        },
      });
      if (result === null)
        return attempts === 0 ? m(msg("No provider available")) : m(msg("Failed to send message."));
      void result.settled.catch(() => {
        console.warn("[voice-commander]", { attempt: attempts, stage: "observe-or-retry" });
        toastManager.add({ type: "error", title: m(msg("Failed to send message.")) });
      });
      return null;
    } catch (error) {
      return thrownErrorMessage(error, m) ?? m(msg("Failed to send message."));
    }
  };
  return useStableCallback(send);
}
