import { useAtomValue } from "@effect/atom-react";
import type { RoutingAuditHistory, RoutingAuditSnapshot } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useLocale, useMessages } from "gt-react";

import type { EnvironmentUsageStatus } from "../../state/usage";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { QuotaRoutingSummary, quotaRoutingSummary } from "./QuotaRoutingSummary";

const METRICS = [
  { key: "astra", label: msg("Astra share") },
  { key: "xhighBad", label: msg("Unsuccessful xhigh runs") },
  { key: "short", label: msg("Delegations under 60 seconds") },
] as const;

function routingMetricDelta(
  snapshots: readonly RoutingAuditSnapshot[],
  key: (typeof METRICS)[number]["key"],
) {
  const latest = snapshots.at(-1)?.[key];
  const previous = snapshots.at(-2)?.[key];
  return latest === undefined || previous === undefined
    ? null
    : Math.round((latest - previous) * 10) / 10;
}

export function RoutingAuditTrend({ history }: { history: RoutingAuditHistory }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const latest = history.snapshots.at(-1);
  const percentage = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const deltaFormat = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  });
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });

  return (
    <div className="min-w-0 space-y-2">
      {history.policyVersion && <p>{gt`Routing policy ${{ version: history.policyVersion }}`}</p>}
      {latest === undefined ? (
        <p className="text-muted-foreground">{gt`No routing audit history yet`}</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            <time dateTime={latest.timestamp}>{time.format(new Date(latest.timestamp))}</time>
            {" · "}
            {gt`${{ total: latest.total }} audited delegations`}
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {METRICS.map(({ key, label }) => {
              const current = latest[key];
              const delta = routingMetricDelta(history.snapshots, key);
              return (
                <div key={key} className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/55 p-2">
                  <h4 className="font-medium">{m(label)}</h4>
                  <div className="flex items-baseline gap-2 tabular-nums">
                    <span className="text-base font-semibold">
                      {current === undefined ? gt`Unavailable` : percentage.format(current / 100)}
                    </span>
                    {delta !== null && (
                      <span
                        className={
                          delta < 0
                            ? "text-success"
                            : delta > 0
                              ? "text-warning"
                              : "text-muted-foreground"
                        }
                      >
                        {gt`Δ ${{ delta: deltaFormat.format(delta) }} pp`}
                      </span>
                    )}
                  </div>
                  <ol className="mt-auto flex h-7 items-end gap-0.5">
                    {history.snapshots.slice(-12).map((snapshot, index) => {
                      const value = snapshot[key];
                      if (value === undefined)
                        return (
                          <li
                            aria-hidden="true"
                            className="min-w-0 flex-1"
                            key={`${snapshot.timestamp}:${snapshot.version}`}
                          />
                        );
                      const label = `${time.format(new Date(snapshot.timestamp))} · ${percentage.format(value / 100)}`;
                      return (
                        <li
                          className="min-w-0 flex-1 rounded-t-sm bg-primary/50"
                          key={`${snapshot.timestamp}:${snapshot.version}`}
                          style={{
                            height: `max(2px, ${value}%)`,
                            opacity:
                              index === Math.min(history.snapshots.length, 12) - 1 ? 1 : 0.55,
                          }}
                        >
                          <span className="sr-only">{label}</span>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function EnvironmentRoutingAudit({ environmentId }: Pick<EnvironmentUsageStatus, "environmentId">) {
  const gt = useGT();
  const audit = useAtomValue(serverEnvironment.routingAudit({ environmentId, input: {} }));
  if (AsyncResult.isSuccess(audit)) return <RoutingAuditTrend history={audit.value} />;
  return (
    <p className="text-muted-foreground">
      {AsyncResult.isFailure(audit) ? gt`Routing audit unavailable` : gt`Loading routing audit…`}
    </p>
  );
}

export function RoutingOptimization({
  environments,
  now,
}: {
  environments: readonly EnvironmentUsageStatus[];
  now: number;
}) {
  const gt = useGT();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const connected = environments.filter((environment) => environment.isConnected);
  if (connected.length === 0) return null;
  return (
    <section
      className="mb-4 space-y-3 rounded-lg border p-3 text-xs"
      aria-label={gt`Automatic routing and trends`}
    >
      <h2 className="text-sm font-semibold">{gt`Automatic routing and trends`}</h2>
      {connected.map(({ environmentId, label, canReadDiagnostics }) => (
        <div
          key={environmentId}
          className="grid gap-3 @3xl/usage-body:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]"
        >
          {connected.length > 1 && <h3 className="col-span-full font-medium">{label}</h3>}
          <QuotaRoutingSummary
            summary={quotaRoutingSummary(configs.get(environmentId)?.providers ?? [], now)}
          />
          {canReadDiagnostics && <EnvironmentRoutingAudit environmentId={environmentId} />}
        </div>
      ))}
    </section>
  );
}
