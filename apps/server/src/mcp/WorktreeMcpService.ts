import {
  CommandId,
  isDelegatedAppThread,
  type GitCommandError,
  type TaskFolderError,
  MessageId,
  type Project,
  type ProjectId,
  WorktreeMcpFailure,
  type WorktreeMcpContinuationStatus,
  type WorktreeMcpHandoffInput,
  type WorktreeMcpHandoffResult,
  type WorktreeMcpMoveProjectInput,
  type WorktreeMcpMoveProjectResult,
  type WorktreeMcpSetupScriptStatus,
  type WorktreeMcpStatusResult,
  type VcsListRefsInput,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import type { McpInvocationScope, McpThreadInvocationScope } from "./McpInvocationContext.ts";

export class WorktreeMcpService extends Context.Service<
  WorktreeMcpService,
  {
    readonly handoff: (
      scope: McpInvocationScope,
      input: WorktreeMcpHandoffInput,
    ) => Effect.Effect<WorktreeMcpHandoffResult, WorktreeMcpFailure>;
    readonly moveProject: (
      scope: McpInvocationScope,
      input: WorktreeMcpMoveProjectInput,
    ) => Effect.Effect<WorktreeMcpMoveProjectResult, WorktreeMcpFailure>;
    readonly status: (
      scope: McpInvocationScope,
    ) => Effect.Effect<WorktreeMcpStatusResult, WorktreeMcpFailure>;
    readonly listRefs: (
      input: Omit<VcsListRefsInput, "cwd"> & {
        readonly worktreePath: string | null;
        readonly workspaceRoot: string;
      },
    ) => Effect.Effect<VcsListRefsResult, GitCommandError | PlatformError.PlatformError>;
  }
>()("t3/mcp/WorktreeMcpService") {}

function failure(code: WorktreeMcpFailure["code"], message: string): WorktreeMcpFailure {
  return new WorktreeMcpFailure({ code, message });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

const asOperationFailed = (prefix: string) =>
  Effect.mapError((error: unknown) =>
    failure("operation_failed", `${prefix}: ${errorMessage(error)}`),
  );

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const setupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const taskFolders = yield* TaskFolders.TaskFolders;
  // The administrator's limit, fixed for the server's life as it is where turns start.
  const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode;

  // Serialize handoffs per thread to avoid creating two worktrees and orphaning one.
  const handoffThreadsInFlight = new Set<string>();

  const requireThreadScope = (scope: McpInvocationScope) =>
    scope.thread === undefined
      ? Effect.fail(
          failure(
            "thread_credential_required",
            "Worktree handoff, project move, and worktree status need an agent running inside the calling T3 thread.",
          ),
        )
      : Effect.succeed(scope as McpThreadInvocationScope);

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("worktree")
      ? Effect.void
      : Effect.fail(
          failure("capability_denied", "This MCP credential does not grant worktree capabilities."),
        );

  const loadThread = (scope: McpThreadInvocationScope) =>
    threadManagement.getThreadRecords(scope.thread.threadId, []).pipe(
      Effect.mapError((error) =>
        error._tag === "OrchestratorProjectionError"
          ? failure("thread_not_found", `Thread '${scope.thread.threadId}' was not found.`)
          : failure(
              "operation_failed",
              `Unable to read thread ${scope.thread.threadId}: ${errorMessage(error)}`,
            ),
      ),
      Effect.filterOrFail(
        (projection) => projection.thread.deletedAt === null,
        () => failure("thread_not_found", `Thread '${scope.thread.threadId}' was not found.`),
      ),
    );

  const loadProject = (scope: McpThreadInvocationScope, projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      asOperationFailed(`Unable to read project ${projectId}`),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              failure(
                "project_not_found",
                `Project '${projectId}' was not found for thread '${scope.thread.threadId}'.`,
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const readDefaultStartFromOrigin = (projectId: ProjectId) =>
    serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, projectId).settings.newWorktreesStartFromOrigin,
      ),
      asOperationFailed("Unable to read server settings"),
    );

  const handoffIds = (scope: McpThreadInvocationScope, operation = "worktree-handoff") =>
    random.uuidV4().pipe(
      Effect.map((uuid) => {
        const part = (kind: string, operation: string) =>
          [kind, "mcp", encodeURIComponent(scope.thread.providerSessionId), operation, uuid].join(
            ":",
          );
        return {
          uuid,
          commandId: CommandId.make(part("command", operation)),
          continuationMessageId: MessageId.make(
            part(
              "message",
              operation === "worktree-handoff"
                ? "worktree-continuation"
                : "move-project-continuation",
            ),
          ),
        };
      }),
      Effect.orDie,
    );

  const removeGitWorktree = (cwd: string, worktree: { path: string; refName: string }) =>
    gitWorkflow
      .removeWorktree({ cwd, path: worktree.path, force: true })
      .pipe(
        Effect.andThen(
          Effect.suspend(() =>
            gitWorkflow.deleteLocalBranch({ cwd, refName: worktree.refName, force: true }),
          ),
        ),
      );

  const continuationStatus = (
    prompt: string | undefined,
    { storedEvents }: Effect.Success<ReturnType<typeof threadManagement.dispatch>>,
  ): WorktreeMcpContinuationStatus =>
    prompt === undefined
      ? { status: "skipped" }
      : {
          status: "scheduled",
          delivery: storedEvents.some(
            ({ event }) => event.type === "run.created" && event.payload.status !== "queued",
          )
            ? "started"
            : "queued",
        };

  const performHandoff = Effect.fn("WorktreeMcpService.performHandoff")(function* (
    scope: McpThreadInvocationScope,
    input: WorktreeMcpHandoffInput,
  ) {
    const alreadyInWorktree = (worktreePath: string) =>
      failure(
        "already_in_worktree",
        `Thread '${scope.thread.threadId}' is already attached to worktree '${worktreePath}'.`,
      );

    const projection = yield* loadThread(scope);
    if (projection.thread.worktreePath !== null) {
      return yield* alreadyInWorktree(projection.thread.worktreePath);
    }
    if (projection.thread.archivedAt !== null) {
      return yield* failure(
        "invalid_request",
        `Thread '${scope.thread.threadId}' is archived and cannot be handed off to a worktree.`,
      );
    }

    const project = yield* loadProject(scope, projection.thread.projectId);
    const projectCwd = project.workspaceRoot;
    // The agent asks, so its thread's modes decide what of the project's own code runs for it:
    // as they are when each piece is about to run, since the fetch in between can take a while.
    const projectCommandsNow = loadThread(scope).pipe(
      Effect.map(({ thread }) =>
        TaskFolders.projectCommandsForAgent(thread.linkOrigin, thread, maxRuntimeMode),
      ),
      // A thread that cannot be read might be below Full access.
      Effect.orElseSucceed((): TaskFolders.ProjectCommands => "agent-below-full-access"),
    );

    // A project that tracks repositories moves into a task folder: its own folder, which need
    // not be a repository, and a worktree of each tracked one.
    const taskPlan = yield* taskFolders
      .plan({ projectId: project.id })
      .pipe(asOperationFailed("Unable to read the project's repositories"));
    yield* TaskFolders.requireSomeRepository(taskPlan).pipe(
      Effect.mapError((error) => failure("invalid_request", error.detail)),
    );
    const projectIsRepository = taskPlan === null || taskPlan.projectIsRepository;
    const localStatus = yield* gitWorkflow
      .localStatus({ cwd: projectCwd })
      .pipe(asOperationFailed("Unable to read git status"));
    if (projectIsRepository && !localStatus.isRepo) {
      return yield* failure(
        "invalid_request",
        `Project workspace '${projectCwd}' is not a git repository.`,
      );
    }

    const localBranchNames = projectIsRepository
      ? yield* gitWorkflow
          .listLocalBranchNames(projectCwd)
          .pipe(asOperationFailed("Unable to list branches"))
      : [];
    if (localBranchNames.includes(input.branch)) {
      const existingRef = yield* gitWorkflow
        .listRefs({ cwd: projectCwd, query: input.branch, refKind: "local" })
        .pipe(
          Effect.map((result) =>
            result.refs.find((ref) => ref.name === input.branch && ref.isRemote !== true),
          ),
          Effect.orElseSucceed(() => undefined),
        );
      const checkoutPath = existingRef?.worktreePath ?? null;
      return yield* failure(
        "invalid_request",
        `Branch '${input.branch}' already exists${
          checkoutPath === null ? "" : ` and is checked out at '${checkoutPath}'`
        }. Choose a different branch name, or delete the existing branch${
          checkoutPath === null ? "" : " and its worktree"
        } first.`,
      );
    }

    let baseRef = input.baseRef;
    if (baseRef === undefined && !projectIsRepository) {
      // Each repository starts from its own default branch.
      baseRef = "HEAD";
    } else if (baseRef === undefined) {
      if (localStatus.refName === null) {
        return yield* failure(
          "invalid_request",
          "Could not determine the current branch of the project workspace (detached HEAD?). Pass baseRef explicitly.",
        );
      }
      baseRef = localStatus.refName;
    }

    const startFromOrigin =
      input.startFromOrigin ?? (yield* readDefaultStartFromOrigin(project.id));

    let worktreeBaseRef = baseRef;
    let baseRefName = baseRef;
    let startedFromOrigin = false;
    if (startFromOrigin && projectIsRepository) {
      const resolvedRemoteBase = yield* gitWorkflow
        .fetchWorktreeBaseCommit({ cwd: projectCwd, refName: baseRef })
        .pipe(asOperationFailed(`Unable to fetch the remote base of '${baseRef}'`));
      if (resolvedRemoteBase !== null) {
        worktreeBaseRef = resolvedRemoteBase.commitSha;
        baseRefName = `refs/remotes/${resolvedRemoteBase.remoteRefName}`;
        startedFromOrigin = true;
      }
    }

    const ids = yield* handoffIds(scope);

    // Mask interruption after worktree creation through setup; binding can detach and interrupt the caller.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const worktree = yield* restore(
          Effect.suspend(
            (): Effect.Effect<
              {
                readonly path: string;
                readonly refName: string;
                readonly taskFolder: string | null;
              },
              GitCommandError | TaskFolderError
            > =>
              taskPlan === null
                ? gitWorkflow
                    .createWorktree({
                      cwd: projectCwd,
                      refName: worktreeBaseRef,
                      newRefName: input.branch,
                      baseRefName,
                      path: null,
                    })
                    .pipe(Effect.map((created) => ({ ...created.worktree, taskFolder: null })))
                : taskFolders
                    .create({
                      plan: taskPlan,
                      branch: input.branch,
                      projectStart: { refName: worktreeBaseRef, baseRefName },
                      baseBranch: input.baseRef,
                      startFromOrigin,
                      projectCommands: projectCommandsNow,
                    })
                    .pipe(
                      Effect.map((created) => {
                        // A layout command is handed the branch name, not the fetched commit.
                        startedFromOrigin =
                          !created.laidOutByProject &&
                          (startedFromOrigin || created.repositoriesStartedFromOrigin);
                        return {
                          path: created.taskFolder.projectPath,
                          refName: created.branch,
                          taskFolder: created.taskFolder.root,
                        };
                      }),
                    ),
          ).pipe(asOperationFailed("Unable to create the worktree")),
        );
        const worktreePath = worktree.path;

        const reportFailed = (logMessage: string) =>
          Effect.catchCause((cause: Cause.Cause<unknown>) => {
            const detail = errorMessage(Cause.squash(cause));
            return Effect.logWarning(logMessage, {
              threadId: scope.thread.threadId,
              worktreePath,
              detail,
            }).pipe(Effect.as({ status: "failed", detail } as const));
          });

        const createdTaskFolder = worktree.taskFolder;
        const removeCreatedWorktree = Effect.suspend(
          (): Effect.Effect<unknown, GitCommandError | TaskFolderError> =>
            createdTaskFolder === null
              ? removeGitWorktree(projectCwd, worktree)
              : taskFolders.remove({
                  root: createdTaskFolder,
                  force: true,
                  forget: true,
                  projectCommands: projectCommandsNow,
                  deleteBranch: worktree.refName,
                }),
        ).pipe(Effect.ignoreCause({ log: true }));

        const recheckAndBind = Effect.gen(function* () {
          // A concurrent UI binding may have landed during git work; do not orphan a second worktree.
          const recheck = yield* loadThread(scope);
          if (recheck.thread.worktreePath !== null) {
            return yield* alreadyInWorktree(recheck.thread.worktreePath);
          }
          if (recheck.thread.archivedAt !== null) {
            return yield* failure(
              "invalid_request",
              `Thread '${scope.thread.threadId}' was archived while the worktree was being created; the handoff was rolled back.`,
            );
          }
          return yield* threadManagement
            .dispatch({
              type: "thread.metadata.update",
              commandId: ids.commandId,
              threadId: scope.thread.threadId,
              branch: worktree.refName,
              worktreePath,
              expectedWorktreePath: null,
              // Binding detaches the session and ends the caller; a later send could lose the race.
              ...(input.continuationPrompt === undefined
                ? {}
                : {
                    continuation: {
                      messageId: ids.continuationMessageId,
                      text: input.continuationPrompt,
                    },
                  }),
            })
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause as Cause.Cause<never>)
                  : Effect.fail(
                      failure(
                        "operation_failed",
                        `Unable to re-point the thread at the worktree: ${errorMessage(Cause.squash(cause))}`,
                      ),
                    ),
              ),
            );
        }).pipe(
          // Do not remove on interruption alone; the thread binding may already have committed.
          Effect.onError((cause) =>
            Cause.hasInterruptsOnly(cause) ? Effect.void : removeCreatedWorktree,
          ),
        );

        const bound = yield* recheckAndBind;
        const continuation = continuationStatus(input.continuationPrompt, bound);

        yield* vcsStatusBroadcaster
          .refreshStatus(worktreePath)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);

        let setupScript: WorktreeMcpSetupScriptStatus = { status: "skipped" };
        // The saved setup script is the project's code too: below Full access it waits for a person.
        const setupWaitsForFullAccess =
          (input.runSetupScript ?? true) &&
          (yield* projectCommandsNow) === "agent-below-full-access";
        if ((input.runSetupScript ?? true) && !setupWaitsForFullAccess) {
          setupScript = yield* setupScriptRunner
            .runForThread({
              threadId: scope.thread.threadId,
              projectId: projection.thread.projectId,
              projectCwd,
              worktreePath,
              project: {
                id: project.id,
                workspaceRoot: project.workspaceRoot,
                scripts: project.scripts,
              },
            })
            .pipe(
              Effect.map((result): WorktreeMcpSetupScriptStatus =>
                result.status === "started"
                  ? {
                      status: "started",
                      scriptName: result.scriptName,
                      terminalId: result.terminalId,
                    }
                  : result.status === "skipped-for-link"
                    ? { status: "skipped" }
                    : { status: "no-script" },
              ),
              reportFailed("worktree handoff setup script failed"),
            );
        }

        const result: WorktreeMcpHandoffResult = {
          worktreePath,
          branch: worktree.refName,
          baseRef,
          startedFromOrigin,
          setupScript,
          continuation,
          note: `${
            continuation.status === "scheduled"
              ? "Handoff recorded. Changing the workspace detaches this provider session, so the current turn ends shortly after this call; the queued continuation prompt then starts the next turn inside the worktree with the conversation preserved. The worktree is not removed automatically when the thread is deleted."
              : "Handoff recorded. Changing the workspace detaches this provider session, so the current turn ends shortly after this call; the conversation continues inside the worktree when the thread receives its next message. Pass continuationPrompt to resume automatically. The worktree is not removed automatically when the thread is deleted."
          }${
            setupWaitsForFullAccess
              ? " Project setup scripts do not run for a handoff from a thread below Full access."
              : ""
          }`,
        };
        return result;
      }),
    );
  });

  const withHandoff = Effect.fn("WorktreeMcpService.withHandoff")(function* <A>(
    callerScope: McpInvocationScope,
    perform: (scope: McpThreadInvocationScope) => Effect.Effect<A, WorktreeMcpFailure>,
  ) {
    yield* requireCapability(callerScope);
    const scope = yield* requireThreadScope(callerScope);
    // Acquire and register cleanup atomically so cancellation cannot strand the guard until restart.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        if (handoffThreadsInFlight.has(scope.thread.threadId)) {
          return Effect.fail(
            failure(
              "handoff_in_progress",
              `A worktree handoff is already in progress for thread '${scope.thread.threadId}'.`,
            ),
          );
        }
        handoffThreadsInFlight.add(scope.thread.threadId);
        return restore(perform(scope)).pipe(
          Effect.ensuring(Effect.sync(() => handoffThreadsInFlight.delete(scope.thread.threadId))),
        );
      }),
    );
  });

  const resolveDestination = Effect.fn("WorktreeMcpService.resolveDestination")(function* (
    scope: McpThreadInvocationScope,
    { projectId, projectQuery }: WorktreeMcpMoveProjectInput,
  ) {
    const isAvailable = (project: Project) =>
      project.deletedAt === null && project.archivedAt == null;
    if (projectId !== undefined) {
      const project = yield* loadProject(scope, projectId);
      if (!isAvailable(project)) {
        return yield* failure("project_not_found", `Project '${projectId}' is unavailable.`);
      }
      return project;
    }
    if (projectQuery === undefined) {
      return yield* failure("invalid_request", "Supply projectId or projectQuery.");
    }

    const query = projectQuery.toLowerCase();
    const matches = new Map<ProjectId, Project>();
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: Effect.Success<ReturnType<typeof projects.listPage>> = yield* projects
        .listPage({ cursor, limit: 100 })
        .pipe(asOperationFailed("Unable to list projects"));
      for (const project of page.projects) {
        if (
          isAvailable(project) &&
          [
            project.title,
            project.repositoryIdentity?.displayName,
            project.repositoryIdentity?.name,
            path.basename(project.workspaceRoot),
          ].some((name) => name?.toLowerCase() === query)
        ) {
          matches.set(project.id, project);
        }
      }
      cursor = page.nextCursor;
    }

    const candidates = [...matches.values()];
    const [project] = candidates;
    if (project === undefined) {
      return yield* failure(
        "project_not_found",
        `No registered project matches '${projectQuery}'.`,
      );
    }
    if (candidates.length > 1) {
      const options = candidates.map(({ title, id }) => `'${title}' (${id})`).join(", ");
      return yield* failure(
        "invalid_request",
        `Project query '${projectQuery}' is ambiguous. Use projectId to select one of: ${options}.`,
      );
    }
    return project;
  });

  const performProjectMove = Effect.fn("WorktreeMcpService.performProjectMove")(function* (
    scope: McpThreadInvocationScope,
    input: WorktreeMcpMoveProjectInput,
  ) {
    const { thread } = yield* loadThread(scope);
    if (thread.archivedAt !== null || isDelegatedAppThread(thread)) {
      return yield* failure(
        "invalid_request",
        "Archived threads and subagent threads cannot move projects.",
      );
    }

    const project = yield* resolveDestination(scope, input);
    const cwd = project.workspaceRoot;
    const ids = yield* handoffIds(scope, "move-project");
    const continuation =
      input.continuationPrompt === undefined
        ? undefined
        : { messageId: ids.continuationMessageId, text: input.continuationPrompt };
    if (continuation !== undefined) {
      yield* threadManagement
        .assertProviderInstanceEnabled({
          projectId: project.id,
          instanceId: thread.modelSelection.instanceId,
          commandId: ids.commandId,
        })
        .pipe(asOperationFailed("Unable to continue in the destination project"));
    }

    const createWorktree = Effect.gen(function* () {
      if (input.useWorktree === false) return null;
      const localStatus = yield* gitWorkflow
        .localStatus({ cwd })
        .pipe(asOperationFailed("Unable to read git status"));
      if (!localStatus.isRepo) {
        if (input.useWorktree === true) {
          return yield* failure(
            "invalid_request",
            `Project workspace '${cwd}' is not a git repository.`,
          );
        }
        return null;
      }

      const baseRef = input.baseRef ?? localStatus.refName;
      if (baseRef === null) {
        return yield* failure(
          "invalid_request",
          "The destination project has a detached HEAD. Pass baseRef explicitly.",
        );
      }
      const startFromOrigin =
        input.startFromOrigin ?? (yield* readDefaultStartFromOrigin(project.id));
      const remoteBase = startFromOrigin
        ? yield* gitWorkflow
            .fetchWorktreeBaseCommit({ cwd, refName: baseRef })
            .pipe(asOperationFailed(`Unable to fetch the remote base of '${baseRef}'`))
        : null;
      const { worktree } = yield* gitWorkflow
        .createWorktree({
          cwd,
          refName: remoteBase?.commitSha ?? baseRef,
          newRefName: input.branch ?? `t3/${ids.uuid}`,
          baseRefName: remoteBase === null ? baseRef : `refs/remotes/${remoteBase.remoteRefName}`,
          path: null,
        })
        .pipe(asOperationFailed("Unable to create the destination worktree"));
      return worktree;
    });

    // A committed move can interrupt its caller. Keep the worktree if the result was lost that way.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const worktree = yield* restore(createWorktree);
        const worktreePath = worktree?.path ?? null;
        const branch = worktree?.refName ?? null;
        const bound = yield* threadManagement
          .dispatch({
            type: "thread.workspace.move",
            commandId: ids.commandId,
            threadId: thread.id,
            expectedProjectId: thread.projectId,
            expectedWorktreePath: thread.worktreePath,
            projectId: project.id,
            worktreePath,
            branch,
            allowDuringActiveTurn: true,
            ...(continuation === undefined ? {} : { continuation }),
          })
          .pipe(
            Effect.onError((cause) =>
              worktree === null || Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : removeGitWorktree(cwd, worktree).pipe(Effect.ignoreCause({ log: true })),
            ),
            Effect.mapError((error) =>
              failure(
                "operation_failed",
                userFacingDispatchErrorMessage(error) ??
                  `Unable to move the thread to the destination project: ${errorMessage(error)}`,
              ),
            ),
          );
        if (worktreePath !== null) {
          yield* vcsStatusBroadcaster
            .refreshStatus(worktreePath)
            .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);
        }
        const result: WorktreeMcpMoveProjectResult = {
          projectId: project.id,
          projectTitle: project.title,
          workspaceRoot: cwd,
          worktreePath,
          branch,
          continuation: continuationStatus(input.continuationPrompt, bound),
          note:
            continuation === undefined
              ? "Move recorded. The live session detaches and the thread waits for its next message in the destination."
              : "Move recorded. The live session detaches and the continuation runs in the destination with the conversation preserved.",
        };
        return result;
      }),
    );
  });

  const handoff: WorktreeMcpService["Service"]["handoff"] = Effect.fn("WorktreeMcpService.handoff")(
    (scope, input) => withHandoff(scope, (caller) => performHandoff(caller, input)),
  );

  const moveProject: WorktreeMcpService["Service"]["moveProject"] = Effect.fn(
    "WorktreeMcpService.moveProject",
  )((scope, input) => withHandoff(scope, (caller) => performProjectMove(caller, input)));

  const status: WorktreeMcpService["Service"]["status"] = Effect.fn("WorktreeMcpService.status")(
    function* (callerScope) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      const projection = yield* loadThread(scope);
      const project = yield* loadProject(scope, projection.thread.projectId);

      const defaultStartFromOrigin = yield* readDefaultStartFromOrigin(project.id);

      const result: WorktreeMcpStatusResult = {
        attached: projection.thread.worktreePath !== null,
        worktreePath: projection.thread.worktreePath,
        branch: projection.thread.branch,
        projectWorkspaceRoot: project.workspaceRoot,
        defaultStartFromOrigin,
      };
      return result;
    },
  );

  const listRefs: WorktreeMcpService["Service"]["listRefs"] = Effect.fn(
    "WorktreeMcpService.listRefs",
  )(function* ({ worktreePath, workspaceRoot, ...refs }) {
    // Storage cleanup removes a worktree but keeps its path on the thread.
    const cwd =
      worktreePath !== null && (yield* fileSystem.exists(worktreePath))
        ? worktreePath
        : workspaceRoot;
    return yield* gitWorkflow.listRefs({ ...refs, cwd });
  });

  return WorktreeMcpService.of({ handoff, moveProject, status, listRefs });
});

export const layer: Layer.Layer<
  WorktreeMcpService,
  never,
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ThreadManagementService.ThreadManagementService
  | ProjectService.ProjectService
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | ProjectSetupScriptRunner.ProjectSetupScriptRunner
  | VcsStatusBroadcaster.VcsStatusBroadcaster
  | TaskFolders.TaskFolders
> = Layer.effect(WorktreeMcpService, make);
