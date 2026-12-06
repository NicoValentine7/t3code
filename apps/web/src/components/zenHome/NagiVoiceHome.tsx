import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleHelpIcon,
  GaugeIcon,
  HourglassIcon,
  LoaderCircleIcon,
  PlusIcon,
  SettingsIcon,
  ShieldQuestionIcon,
  UnplugIcon,
  WifiOffIcon,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useCommanderVoiceSend } from "../../voice/useCommanderVoiceSend";
import { cn } from "~/lib/utils";
import { ZenVoiceButton, zenVoiceSupported } from "../chat/ZenVoiceButton";
import { SidebarInset } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  buildHomeBoard,
  type HomeAttentionKind,
  type HomeThreadEntry,
  type HomeWorkingKind,
} from "./NagiVoiceHome.logic";
import { NagiBriefingBoard, NagiGateSwitch } from "./NagiGate";
import { useNagiGateMode } from "./useNagiGateMode";

type IconType = ComponentType<{ className?: string }>;

const ATTENTION_ICON: Record<HomeAttentionKind, IconType> = {
  limited: GaugeIcon,
  failed: CircleAlertIcon,
  approval: ShieldQuestionIcon,
  input: CircleHelpIcon,
  offline: WifiOffIcon,
};

const WORKING_ICON: Record<HomeWorkingKind, IconType> = {
  working: LoaderCircleIcon,
  waiting: HourglassIcon,
  connecting: LoaderCircleIcon,
};

/**
 * Nagi T3 Home: speak to start, see what runs in the background, and see what is stuck,
 * with no thread to pick first. Things that need the user sit on top.
 */
export function NagiVoiceHome() {
  const gt = useGT();
  const threads = useVisibleThreadShells();
  const { environments } = useEnvironments();
  const handleNewThread = useNewThreadHandler();
  const { autoThreadEnvironmentId, openScratchProject } = useScratchProject();
  const sendCommanderVoice = useCommanderVoiceSend();
  const [gateMode] = useNagiGateMode();
  const board = buildHomeBoard(threads);
  const disconnected = environments.filter(
    (environment) => environment.connection.phase !== "connected",
  ).length;
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);

  const openDraft = async (environmentId: EnvironmentId) => {
    const project = await openScratchProject(environmentId);
    if (project === null) return null;
    return handleNewThread(scopeProjectRef(project.environmentId, project.id));
  };

  const prepare = () => {
    const environmentId = autoThreadEnvironmentId(null);
    return environmentId === null
      ? { ok: false as const, reason: gt`No connected machine can take this yet` }
      : { ok: true as const, target: environmentId };
  };

  const deliver = (text: string, environmentId: EnvironmentId) =>
    sendCommanderVoice(text, { originId: environmentId });

  const startLabel = gt`Start a new chat`;
  const settingsLabel = gt`Settings`;
  const disconnectedLabel = gt`${disconnected} machine(s) disconnected`;

  return (
    <SidebarInset {...contentArea} role="main" className="h-dvh min-h-0 overflow-hidden">
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 py-4 sm:py-8">
          <div className="flex items-center justify-end gap-1">
            <NagiGateSwitch />
            {disconnected > 0 ? (
              <SharedTooltipTrigger
                render={
                  <Link
                    to="/settings/connections"
                    aria-label={disconnectedLabel}
                    className="inline-flex size-9 items-center justify-center rounded-full text-destructive outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
                label={disconnectedLabel}
              >
                <UnplugIcon className="size-5" />
              </SharedTooltipTrigger>
            ) : null}
            <SharedTooltipTrigger
              render={
                <Link
                  to="/settings/general"
                  aria-label={settingsLabel}
                  className="inline-flex size-9 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
              label={settingsLabel}
            >
              <SettingsIcon className="size-5" />
            </SharedTooltipTrigger>
          </div>

          {gateMode === "briefing" ? (
            <NagiBriefingBoard />
          ) : (
            <>
              {board.attention.length > 0 ? (
                <HomeSection title={gt`Needs you`} tone="attention">
                  {board.attention.map((entry) => (
                    <HomeThreadCard
                      key={`${entry.thread.environmentId}:${entry.thread.id}`}
                      entry={entry}
                      icon={ATTENTION_ICON[entry.kind]}
                      label={attentionLabel(entry.kind, gt)}
                      tone="attention"
                    />
                  ))}
                </HomeSection>
              ) : null}

              <div className="flex flex-col items-center py-4">
                {zenVoiceSupported ? (
                  <ZenVoiceButton prepare={prepare} deliver={deliver} />
                ) : (
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={startLabel}
                        onClick={() => {
                          const environmentId = autoThreadEnvironmentId(null);
                          if (environmentId !== null) void openDraft(environmentId);
                        }}
                        className="inline-flex size-12 items-center justify-center rounded-full bg-foreground text-background outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      />
                    }
                    label={startLabel}
                  >
                    <PlusIcon className="size-5" />
                  </SharedTooltipTrigger>
                )}
              </div>

              {board.working.length > 0 ? (
                <HomeSection title={gt`Running in the background`} tone="working">
                  {board.working.map((entry) => (
                    <HomeThreadCard
                      key={`${entry.thread.environmentId}:${entry.thread.id}`}
                      entry={entry}
                      icon={WORKING_ICON[entry.kind]}
                      label={workingLabel(entry.kind, gt)}
                      tone="working"
                    />
                  ))}
                </HomeSection>
              ) : null}
            </>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

type Gt = ReturnType<typeof useGT>;

function attentionLabel(kind: HomeAttentionKind, gt: Gt): string {
  switch (kind) {
    case "limited":
      return gt`Stopped at a usage limit`;
    case "failed":
      return gt`Stopped with an error`;
    case "approval":
      return gt`Waiting for your approval`;
    case "input":
      return gt`Waiting for your answer`;
    case "offline":
      return gt`Machine offline`;
  }
}

function workingLabel(kind: HomeWorkingKind, gt: Gt): string {
  switch (kind) {
    case "working":
      return gt`Working`;
    case "waiting":
      return gt`Waiting on other work`;
    case "connecting":
      return gt`Starting`;
  }
}

function HomeSection({
  title,
  tone,
  children,
}: {
  title: string;
  tone: "attention" | "working";
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2
        className={cn(
          "px-1 text-sm font-medium",
          tone === "attention" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {title}
      </h2>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}

function HomeThreadCard<K extends string>({
  entry,
  icon: Icon,
  label,
  tone,
}: {
  entry: HomeThreadEntry<K>;
  icon: IconType;
  label: string;
  tone: "attention" | "working";
}) {
  const { thread } = entry;
  return (
    <li>
      <SharedTooltipTrigger
        render={
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
            className={cn(
              "flex items-center gap-3 rounded-2xl px-4 py-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              tone === "attention"
                ? "bg-destructive/10 hover:bg-destructive/15"
                : "bg-muted/60 hover:bg-muted",
            )}
          />
        }
        label={label}
      >
        <Icon
          className={cn(
            "size-5 shrink-0",
            tone === "attention" ? "text-destructive" : "text-muted-foreground",
          )}
        />
        <span className="min-w-0 flex-1 truncate text-base text-foreground">{thread.title}</span>
        <span className="hidden shrink-0 text-sm text-muted-foreground sm:inline">{label}</span>
      </SharedTooltipTrigger>
    </li>
  );
}
