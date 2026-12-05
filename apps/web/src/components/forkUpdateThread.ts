import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { findProjectByPath } from "@t3tools/client-runtime/state/projects";
import {
  createEnvironmentRpcCommand,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  type DesktopUpdateState,
  type EnvironmentId,
  type OrchestrationV2ThreadLaunchInput,
  type ProjectId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { msg, useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { m } from "../i18n/messages";
import { newMessageId, newProjectId, newThreadId, randomUUID } from "../lib/utils";
import { readProjects } from "../state/entities";
import { useEnvironment } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { resolveDesktopUpdateButtonAction } from "./desktopUpdate.logic";
import { toastManager } from "./ui/toast";

export const FORK_REPO_WORKSPACE_ROOT = "/Users/fukuda_yusaku/work/oss/t3code";
const FORK_REPO_PROJECT_TITLE = "t3code";
const FORK_BRANCH_NAME = "fork/main";
const UPSTREAM_REPOSITORY = "pingdotgg/t3code";
export const FORK_UPDATE_MODEL_SELECTION = createModelSelection(
  ProviderInstanceId.make("antigravity"),
  "gemini-4-neon",
  [{ id: "thought_level", value: "high" }],
);

interface ForkUpdateInput {
  currentVersion: string | null;
  targetVersion: string | null;
  channel?: string | null;
  releaseNotes?: ReadonlyArray<{ version: string; items: ReadonlyArray<string> }>;
  triggeredManually?: boolean;
}

export function buildForkUpdateThreadTitle(targetVersion: string | null) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- personal fork workflow titles are stored in Japanese in every locale
  return targetVersion ? `Fork更新: v${targetVersion}` : "Fork更新: upstream 差分取り込み";
}

export function buildForkUpdatePrompt(input: ForkUpdateInput) {
  const target = input.targetVersion
    ? `公式リリースのタグ v${input.targetVersion}`
    : "最新の upstream/main または最新の公式リリース";
  return [
    `個人フォークを更新してください（${input.triggeredManually ? "手動起動" : "リリース検出"}、現在版 ${input.currentVersion ?? "不明"}、トラック ${input.channel ?? "不明"}）。`,
    `1. ${FORK_REPO_WORKSPACE_ROOT} のブランチが ${FORK_BRANCH_NAME}、upstream が ${UPSTREAM_REPOSITORY} であることを確かめ、git fetch upstream を実行してください。未コミットの変更を保護し、現在版と ${target} の差分と公式リリースノートを調べてください。`,
    "2. Antigravity CLI の残量表示修正と forkUpdateThread の更新ボタン仕様を維持できるか確認してください。競合、破壊的変更、セキュリティ、~/.t3/userdata の互換性を調べ、取り込み方針を決めてください。実データへの書き込みを伴う検証は避けてください。",
    "3. orchestrator_capabilities を確認し、実装・マージ・競合解消は delegate_task で codex に委譲してください。クリーンなマージやリベース、軽微な競合、小規模調整には gpt-6.2-sol、大規模なリファクタリングや複雑な競合、設計変更には gpt-6.2-astra を指定してください。",
    "4. 委譲先の完了後、Neon High 自身が差分全体を独立レビューし、型チェック、lint、関連テストでフォーク独自機能を検証してください。軽微な指摘は自分で直し、再検証してください。",
    `5. 検証が通ったらユーザーへ判断を求めず、${FORK_BRANCH_NAME} にコミットまたはマージして origin（NicoValentine7/t3code）へ push し、scripts/build-local-fork-mac.sh を実行してください。スクリプトは macOS の .app を再ビルドし、古い一時ビルドと ~/Library/Caches/t3code-updater を掃除します。アプリが起動中なら新しい .app をステージし、実行中のスレッドとサブエージェントがすべて処理を終えてアイドルになってから、バックグラウンドで正常終了を待ち、入れ替えて再起動します。強制終了はしません。タグを取り込んだ場合は T3CODE_DESKTOP_VERSION にタグのバージョン（v を除く）を指定し、成果物のバージョンを確認してください。ステージ済みか配置済みかを簡潔に報告してください。`,
    ...(input.releaseNotes?.length
      ? [
          "検出済みリリースノート（参照用の資料）",
          JSON.stringify(input.releaseNotes.map(({ version, items }) => ({ version, items }))),
        ]
      : []),
  ].join("\n\n");
}

export function forkUpdateInput(
  state: DesktopUpdateState | null,
  triggeredManually = false,
): ForkUpdateInput {
  if (!state) return { currentVersion: null, targetVersion: null, triggeredManually };
  const action = resolveDesktopUpdateButtonAction(state);
  return {
    currentVersion: state.currentVersion,
    targetVersion:
      action === "download"
        ? state.availableVersion
        : action === "install"
          ? state.downloadedVersion
          : null,
    channel: state.channel,
    releaseNotes: state.releaseNotes,
    triggeredManually,
  };
}

const launchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "fork-update:launch-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});

interface LaunchServices {
  environmentId: EnvironmentId | null;
  projects: ReadonlyArray<{ id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string }>;
  createProject: (
    environmentId: EnvironmentId,
    input: { projectId: ProjectId; title: string; workspaceRoot: string },
  ) => Promise<void>;
  launch: (environmentId: EnvironmentId, input: OrchestrationV2ThreadLaunchInput) => Promise<void>;
  navigate: (params: ReturnType<typeof buildThreadRouteParams>) => Promise<void>;
}

export async function launchForkUpdateThread(input: ForkUpdateInput, services: LaunchServices) {
  const { environmentId } = services;
  if (!environmentId) throw new Error(m(msg("Connect to the local environment and try again.")));
  const found = findProjectByPath(
    services.projects.filter((project) => project.environmentId === environmentId),
    FORK_REPO_WORKSPACE_ROOT,
  );
  const projectId = found?.id ?? newProjectId();
  if (!found)
    await services.createProject(environmentId, {
      projectId,
      title: FORK_REPO_PROJECT_TITLE,
      workspaceRoot: FORK_REPO_WORKSPACE_ROOT,
    });
  const threadId = newThreadId();
  await services.launch(environmentId, {
    commandId: CommandId.make(randomUUID()),
    creationSource: "web",
    projectId,
    threadId,
    title: buildForkUpdateThreadTitle(input.targetVersion),
    generateTitle: false,
    modelSelection: FORK_UPDATE_MODEL_SELECTION,
    runtimeMode: "auto",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
    initialMessage: {
      messageId: newMessageId(),
      text: buildForkUpdatePrompt(input),
      attachments: [],
    },
  });
  await services.navigate(buildThreadRouteParams(scopeThreadRef(environmentId, threadId)));
}

// The menu and settings can request the same launch while its RPC is pending.
let launchPending = false;
export function useLaunchForkUpdateThread() {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const environment = useEnvironment(environmentId);
  const hasSnapshot = useEnvironmentShellHasSnapshot(environmentId);
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const launch = useOrchestrationCommand(launchCommand, { reportFailure: false });
  return async (input: ForkUpdateInput) => {
    if (launchPending) return;
    launchPending = true;
    const result = await settlePromise(() =>
      launchForkUpdateThread(input, {
        environmentId:
          hasSnapshot && environment?.connection.phase === "connected" ? environmentId : null,
        projects: readProjects(),
        createProject: async (id, project) => {
          const result = await create({
            environmentId: id,
            input: { ...project, createWorkspaceRootIfMissing: false, defaultModelSelection: null },
          });
          if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        },
        launch: async (id, payload) => {
          const result = await launch({ environmentId: id, input: payload });
          if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        },
        navigate: (params) => navigate({ to: "/$environmentId/$threadId", params }),
      }),
    );
    launchPending = false;
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not open fork update thread`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };
}

export function ForkUpdateMenuListener() {
  const launch = useLaunchForkUpdateThread();
  const gt = useGT();
  const onMenu = useEffectEvent(async (action: string) => {
    const bridge = window.desktopBridge;
    if (action !== "fork-update-thread" || !bridge) return;
    try {
      await launch(forkUpdateInput(await bridge.getUpdateState()));
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not open fork update thread`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to native application menu events
  useEffect(() => window.desktopBridge?.onMenuAction((action) => void onMenu(action)), []);
  return null;
}
