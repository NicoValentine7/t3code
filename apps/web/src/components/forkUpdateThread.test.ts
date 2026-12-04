import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildForkUpdatePrompt,
  buildForkUpdateThreadTitle,
  FORK_REPO_WORKSPACE_ROOT,
  FORK_UPDATE_MODEL_SELECTION,
  launchForkUpdateThread,
} from "./forkUpdateThread";

const input = {
  currentVersion: "1.0.0",
  targetVersion: "1.1.0",
  channel: "latest",
  releaseNotes: [{ version: "1.1.0", items: ["New feature"] }],
};
const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("fork");

describe("fork updates", () => {
  it("selects Neon High and includes the update and review workflow", () => {
    expect(FORK_UPDATE_MODEL_SELECTION).toEqual({
      instanceId: "antigravity",
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    });
    const prompt = buildForkUpdatePrompt(input);
    for (const item of [
      "1.0.0",
      "v1.1.0",
      "New feature",
      "pingdotgg/t3code",
      FORK_REPO_WORKSPACE_ROOT,
      "fork/main",
      "orchestrator_capabilities",
      "delegate_task",
      "gpt-6.2-sol",
      "gpt-6.2-astra",
      "Neon High 自身が差分全体を独立レビュー",
      "origin（NicoValentine7/t3code）へ push",
      "scripts/build-local-fork-mac.sh",
      "macOS の .app",
      "アプリが起動中なら新しい .app をステージ",
      "実行中のスレッドとサブエージェントがすべて処理を終えてアイドルになってから",
      "バックグラウンドで正常終了を待ち、入れ替えて再起動します",
      "強制終了はしません",
    ])
      expect(prompt).toContain(item);
    expect(
      buildForkUpdatePrompt({ currentVersion: null, targetVersion: null, triggeredManually: true }),
    ).toContain("最新の upstream/main");
    expect(buildForkUpdateThreadTitle(null)).toBe("Fork更新: upstream 差分取り込み");
  });

  it.each([true, false])(
    "launches and navigates with an existing local project: %s",
    async (exists) => {
      const services = {
        environmentId,
        projects: [
          {
            environmentId: exists ? environmentId : EnvironmentId.make("remote"),
            id: projectId,
            workspaceRoot: FORK_REPO_WORKSPACE_ROOT + "/",
          },
        ],
        createProject: vi.fn<Parameters<typeof launchForkUpdateThread>[1]["createProject"]>(
          async () => {},
        ),
        launch: vi.fn<Parameters<typeof launchForkUpdateThread>[1]["launch"]>(async () => {}),
        navigate: vi.fn(async () => {}),
      };
      await launchForkUpdateThread(input, services);
      const created = services.createProject.mock.calls[0]?.[1];
      if (exists) expect(created).toBeUndefined();
      else
        expect(services.createProject).toHaveBeenCalledWith(environmentId, {
          projectId: expect.any(String),
          title: "t3code",
          workspaceRoot: FORK_REPO_WORKSPACE_ROOT,
        });
      const payload = services.launch.mock.calls[0]![1];
      expect(services.launch).toHaveBeenCalledWith(
        environmentId,
        expect.objectContaining({
          projectId: created?.projectId ?? projectId,
          threadId: expect.any(String),
          title: "Fork更新: v1.1.0",
          generateTitle: false,
          modelSelection: FORK_UPDATE_MODEL_SELECTION,
          runtimeMode: "auto",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: expect.any(String),
            text: buildForkUpdatePrompt(input),
            attachments: [],
          },
        }),
      );
      expect(services.navigate).toHaveBeenCalledWith({ environmentId, threadId: payload.threadId });
    },
  );
});
