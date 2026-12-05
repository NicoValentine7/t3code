import { type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import {
  delegationQuotaAlternatives,
  evaluateProviderQuota,
  isQuotaRoutingProvider,
  recommendEntryModel,
  type QuotaHealth,
} from "@t3tools/shared/usageLimits";
import { useGT, useLocale } from "gt-react";

export const QUOTA_HEALTH_DOT = {
  healthy: "bg-success",
  conserving: "bg-warning",
  exhausted: "bg-error",
  unknown: "bg-muted-foreground/60",
} satisfies Record<QuotaHealth, string>;

export function quotaRoutingSummary(providers: readonly ServerProvider[], now: number) {
  const quotas = providers
    .filter((provider) => isQuotaRoutingProvider(provider) && provider.usageLimits !== undefined)
    .map((provider) => ({ provider, ...evaluateProviderQuota(provider, now) }));
  const entry = recommendEntryModel(providers, now)?.selection;
  const alternatives = delegationQuotaAlternatives(providers, now);
  const delegation = (
    alternatives.find((candidate) => candidate.provider.driver === "codex") ?? alternatives[0]
  )?.selection;
  const health: QuotaHealth =
    (["exhausted", "conserving", "healthy"] as const).find((status) =>
      quotas.some((quota) => quota.health === status),
    ) ?? "unknown";
  return { quotas, entry, delegation, health };
}

export function QuotaRoutingSummary({
  summary,
}: {
  summary: ReturnType<typeof quotaRoutingSummary>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const status = {
    healthy: gt`Quota available`,
    conserving: gt`Quota is getting low`,
    exhausted: gt`At least one quota is exhausted`,
    unknown: gt`Quota data unavailable`,
  }[summary.health];
  const modelLabel = (selection: ModelSelection | undefined) => {
    if (!selection) return gt`No recommendation`;
    const provider = summary.quotas.find(
      (quota) => quota.provider.instanceId === selection.instanceId,
    )?.provider;
    return provider ? `${selection.model} · ${provider.displayName}` : selection.model;
  };
  return (
    <div className="min-w-0 space-y-2">
      <p className="flex items-center gap-2 font-medium">
        <span
          className={`size-1.5 shrink-0 rounded-full ${QUOTA_HEALTH_DOT[summary.health]}`}
          aria-hidden="true"
        />
        {status}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt>{gt`Recommended entry model`}</dt>
        <dd className="wrap-anywhere font-medium">{modelLabel(summary.entry)}</dd>
        <dt>{gt`Recommended delegation model`}</dt>
        <dd className="wrap-anywhere font-medium">{modelLabel(summary.delegation)}</dd>
      </dl>
      {summary.quotas.length > 0 && (
        <ul className="space-y-1 border-t border-current/15 pt-2 tabular-nums">
          {summary.quotas.map(({ provider, usedPercent, resetsAt, health }) => (
            <li key={provider.instanceId} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 wrap-anywhere">{provider.displayName}</span>
              <span className="flex shrink-0 items-baseline gap-1">
                <span
                  className={`size-1.5 shrink-0 rounded-full ${QUOTA_HEALTH_DOT[health]}`}
                  aria-hidden="true"
                />
                {usedPercent === undefined
                  ? gt`Unavailable`
                  : gt`${{ percent: percent.format((100 - usedPercent) / 100) }} left`}
                {resetsAt && (
                  <time dateTime={resetsAt}>
                    {gt`Resets ${{
                      time: new Date(resetsAt).toLocaleString(locale, {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      }),
                    }}`}
                  </time>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
