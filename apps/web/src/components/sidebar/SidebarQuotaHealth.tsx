import { useAtomValue } from "@effect/atom-react";
import {
  resolveProjectProviderInstanceEnabled,
  type ScopedProjectRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ActivityIcon } from "lucide-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useQuietThreadShell } from "../../state/entities";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  QUOTA_HEALTH_DOT,
  QuotaRoutingSummary,
  quotaRoutingSummary,
} from "../usage/QuotaRoutingSummary";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { getAppModalReturnThreadTarget, isAppModalPage, useCloseAppModal } from "./mainAppLocation";

export function SidebarQuotaHealth({
  defaultProjectRef,
}: {
  defaultProjectRef: ScopedProjectRef | null;
}) {
  const navigate = useNavigate();
  const close = useCloseAppModal();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const pathname = useLocation({ select: (location) => location.pathname });
  const threadTarget = useThreadRouteTarget();
  const target = isAppModalPage(pathname) ? getAppModalReturnThreadTarget() : threadTarget;
  const shell = useQuietThreadShell(target?.kind === "server" ? target.threadRef : null);
  const draft = useComposerDraftStore((state) =>
    target?.kind === "draft" ? state.getDraftSession(target.draftId) : null,
  );
  const primary = useAtomValue(primaryEnvironmentIdAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const environmentId =
    draft?.environmentId ??
    shell?.environmentId ??
    (target?.kind === "server"
      ? target.threadRef.environmentId
      : (defaultProjectRef?.environmentId ?? primary));
  const config = environmentId === null ? undefined : configs.get(environmentId);
  const providers =
    config?.providers.filter((provider) =>
      resolveProjectProviderInstanceEnabled(
        config.settings,
        draft?.projectId ??
          shell?.projectId ??
          (target === null ? (defaultProjectRef?.projectId ?? null) : null),
        provider.instanceId,
      ),
    ) ?? [];
  return (
    <QuotaHealthButton
      providers={providers}
      onOpen={() => {
        if (isMobile) setOpenMobile(false);
        void (pathname === "/usage" ? close() : navigate({ to: "/usage" }));
      }}
    />
  );
}

export function QuotaHealthButton({
  providers,
  onOpen,
}: {
  providers: readonly ServerProvider[];
  onOpen: () => void;
}) {
  const gt = useGT();
  const now = Date.parse(useNowMinute() + "Z");
  const summary = quotaRoutingSummary(providers, now);
  return (
    <SharedTooltipTrigger
      align="start"
      label={<QuotaRoutingSummary summary={summary} />}
      render={
        <SidebarMenuButton aria-label={gt`Usage and routing health`} onClick={onOpen} size="icon">
          <ActivityIcon />
          <span
            aria-hidden="true"
            data-quota-health={summary.health}
            className={`absolute end-1 top-1 size-1.5 rounded-full ${QUOTA_HEALTH_DOT[summary.health]}`}
          />
        </SidebarMenuButton>
      }
    />
  );
}
