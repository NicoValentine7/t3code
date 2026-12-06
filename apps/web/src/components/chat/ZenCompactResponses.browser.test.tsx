import { page, userEvent } from "vite-plus/test/browser";
import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-12-06T05:00:00.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const ZEN_LONG_RESPONSE = [
  "## 結論",
  "",
  "スリム化 UI を入れて、テストと型チェックが通ったで。",
  "",
  "## 変更したファイル",
  "",
  "- [ChatView.tsx](/repo/apps/web/src/components/ChatView.tsx:3427) で手入力欄を隠した",
  "- [TimelineAssistantRows.tsx](/repo/apps/web/src/components/chat/TimelineAssistantRows.tsx) に要点表示を足した",
  "",
  "![ライトモード](/repo/.claude/screenshots/zen-light.png)",
  "",
  "## 検証",
  "",
  "単体テスト 3379 件が通った。",
].join("\n");

function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function zenMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
  runId: string | null = null,
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: runId === null ? null : RunId.make(runId),
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
  };
}

async function renderZenTimeline(
  entries: ReadonlyArray<Entry>,
  props: Partial<TimelineProps> = {},
) {
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 860px; display: flex; flex-direction: column;";
  return render(
    <MessagesTimeline
      {...baseProps()}
      zenCompactResponses
      timelineEntries={entries as Entry[]}
      {...props}
    />,
    { container },
  );
}

describe("T3 Zen compact responses", () => {
  it("opens a long response at its verbatim opening with evidence chips", async () => {
    await using screen = await renderZenTimeline([
      zenMessage("u1", "user", "スリム化して"),
      zenMessage("a1", "assistant", ZEN_LONG_RESPONSE),
    ]);

    await expect
      .element(screen.getByText("スリム化 UI を入れて、テストと型チェックが通ったで。"))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("単体テスト 3379 件が通った。");
    await expect.element(screen.getByRole("link", { name: /ChatView\.tsx/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Show images" })).toBeVisible();

    const toggle = screen.getByRole("button", { name: "Show full response" });
    await userEvent.click(toggle);
    await expect.element(screen.getByText("単体テスト 3379 件が通った。")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("button", { name: "Show full response" })).toHaveFocus();
    expect(document.body.textContent).not.toContain("単体テスト 3379 件が通った。");
  });

  it("walks the chips with the arrow keys", async () => {
    await using screen = await renderZenTimeline([
      zenMessage("a1", "assistant", ZEN_LONG_RESPONSE),
    ]);
    const toggle = screen.getByRole("button", { name: "Show full response" });
    (toggle.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(screen.getByRole("button", { name: "Show images" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(toggle).toHaveFocus();
  });

  it("keeps a short response whole without chips", async () => {
    await using screen = await renderZenTimeline([
      zenMessage("a1", "assistant", "push まで終わったで"),
    ]);
    await expect.element(screen.getByText("push まで終わったで")).toBeVisible();
    expect(page.getByRole("button", { name: "Show full response" }).elements()).toHaveLength(0);
  });
});
