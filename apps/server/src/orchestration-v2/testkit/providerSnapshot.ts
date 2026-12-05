import type { ProviderDriverKind, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

export function providerSnapshotWithoutModels(
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
): ManagedServerProvider {
  const snapshot: ServerProvider = {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "1970-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
  return {
    getSnapshot: Effect.succeed(snapshot),
    refresh: Effect.succeed(snapshot),
    streamChanges: Stream.empty,
    resolveMaintenance: () => Effect.die("maintenance is not used by orchestration tests"),
    applyUsageLimits: () => Effect.die("usage is not used by the provider snapshot fixture"),
  };
}
