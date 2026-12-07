import { msg, plural, part } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import {
  CommandId,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { stageComposerDraftSend, type ComposerThreadTarget } from "../../composerDraftStore";
import { releaseDraftAttachments } from "../../lib/attachmentUploadQueue";
import type { buildMessageContext } from "../../lib/composerContextRecords";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  type ComposerSendSnapshot,
  deriveComposerSendTitle,
  type makeThreadErrorSetter,
  withMessageContext,
} from "../ChatView.logic";
import {
  draftFanoutSelectionsAtom,
  draftSendState,
  type MultipleModelTarget,
  type prepareTurnAttachments,
} from "./chatViewSend";
import {
  bindComposerJournalAttachments,
  updatePendingComposerSend,
  writePendingComposerSend,
  type ComposerJournalTurn,
  type PendingComposerSend,
} from "./composerSendJournal";
import type { useLocalDispatchState } from "./useLocalDispatchState";

interface MultipleModelSendInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly runtimeMode: RuntimeMode;
  readonly startFromOrigin: boolean;
  readonly worktreeRepositories: ReadonlyArray<{ readonly path: string }> | undefined;
  readonly resetLocalDispatch: ReturnType<typeof useLocalDispatchState>["resetLocalDispatch"];
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
}

export function useMultipleModelSend(input: MultipleModelSendInput) {
  const {
    environmentId,
    routeThreadKey,
    composerDraftTarget,
    runtimeMode,
    startFromOrigin,
    worktreeRepositories,
    resetLocalDispatch,
    setThreadError,
  } = input;
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);

  return async ({
    threadId,
    project,
    branch,
    selections,
    targets,
    sendSnapshot,
    createdAt,
    attachmentsPromise,
    usesAttachmentUploads,
    readFileBlockReason,
    buildOutgoingMessageContext,
    draftChangedDuringPreparation,
    finish,
    onPending,
  }: {
    readonly threadId: ThreadId;
    readonly project: EnvironmentProject;
    readonly branch: string;
    readonly selections: ReadonlyArray<ModelSelection>;
    readonly targets: ReadonlyArray<MultipleModelTarget>;
    readonly sendSnapshot: ComposerSendSnapshot;
    readonly createdAt: string;
    readonly attachmentsPromise: ReturnType<typeof prepareTurnAttachments>;
    readonly usesAttachmentUploads: boolean;
    readonly readFileBlockReason: () => string | null;
    readonly buildOutgoingMessageContext: (
      attachmentIds: ReadonlyArray<string>,
    ) => ReturnType<typeof buildMessageContext>;
    readonly draftChangedDuringPreparation: () => boolean;
    readonly finish: (send: PendingComposerSend) => Promise<boolean>;
    readonly onPending: (send: PendingComposerSend) => void;
  }) => {
    const originals = sendSnapshot.attachments;
    const revision = CommandId.make(randomUUID());
    const title = deriveComposerSendTitle(sendSnapshot);
    const context = buildOutgoingMessageContext(originals.map((attachment) => attachment.id));
    const turns = targets.map((target): ComposerJournalTurn => ({
      commandId: CommandId.make(randomUUID()),
      threadId: newThreadId(),
      message: {
        messageId: newMessageId(),
        role: "user",
        attachments: [],
        ...withMessageContext({ text: target.text, context }),
      },
      modelSelection: target.selection,
      titleSeed: title,
      runtimeMode,
      interactionMode: DEFAULT_INTERACTION_MODE,
      bootstrap: {
        createThread: {
          projectId: project.id,
          title,
          modelSelection: target.selection,
          runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          branch,
          worktreePath: null,
          createdAt,
        },
        prepareWorktree: {
          projectCwd: project.workspaceRoot,
          baseBranch: branch,
          requireWorktree: true,
          ...(startFromOrigin ? { startFromOrigin: true } : {}),
          ...(worktreeRepositories ? { repositories: worktreeRepositories } : {}),
        },
        runSetupScript: true,
      },
      createdAt,
    }));
    const send: PendingComposerSend = {
      revision,
      source: scopeThreadRef(environmentId, threadId),
      draftTarget: composerDraftTarget,
      attachments: originals,
      usesAttachmentUploads,
      turns,
    };

    let journaled = false;
    const result = await settlePromise(async () => {
      if (draftChangedDuringPreparation()) {
        throw new Error(
          m(msg("Draft changed while preparing this message. Review it and send again.")),
        );
      }
      await writePendingComposerSend(send, () => {
        if (!draftChangedDuringPreparation()) {
          stageComposerDraftSend(composerDraftTarget, revision);
        }
      });
      journaled = true;
      const attachments = await attachmentsPromise;
      const fileBlockReason = readFileBlockReason();
      if (fileBlockReason !== null) throw new Error(fileBlockReason);
      setThreadError(threadId, null);
      const starts = await Promise.all(
        turns.map((turn) =>
          startThreadTurn({
            environmentId,
            input: bindComposerJournalAttachments(turn, originals, attachments),
          }),
        ),
      );
      const remaining = turns.filter((_, index) => starts[index]?._tag === "Failure");
      const count = turns.length - remaining.length;
      if (count > 0) {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: m(
              msg`${plural(
                { count },
                {
                  one: part`Started ${{ count }} thread in background`,
                  other: part`Started ${{ count }} threads in background`,
                },
              )}`,
            ),
          }),
        );
      }
      if (appAtomRegistry.get(fanoutSelectionsAtom) === selections) {
        appAtomRegistry.set(
          fanoutSelectionsAtom,
          remaining.length > 0 ? remaining.flatMap((turn) => turn.modelSelection ?? []) : null,
        );
      }
      if (remaining.length > 0) {
        await updatePendingComposerSend(send, remaining);
        onPending({ ...send, turns: remaining });
      } else if ((await finish(send)) && usesAttachmentUploads) {
        releaseDraftAttachments(originals);
      }
    });
    if (result._tag === "Failure") {
      setThreadError(
        threadId,
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to send messages.")),
      );
      if (journaled) onPending(send);
    }
    sendInFlightRef.current = false;
    resetLocalDispatch();
  };
}
