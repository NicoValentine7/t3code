// @effect-diagnostics nodeBuiltinImport:off - Seed regular files and symlinks for a real-filesystem read.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import { parseRoutingAuditHistory, readRoutingAuditHistory } from "./routingAuditHistory.ts";

const old =
  "2026-12-04T03:26:07Z\tv1.0\ttotal=232\tastra=42.7%\txhigh_bad=20.9%\tsol_med_bad=5.1%\tsig=astra-overuse";
const latest =
  "2026-12-05T00:00:04Z\tv1.2\ttotal=240\tastra=41.2%\txhigh_bad=20.9%\tsol_med_bad=5.1%\tshort=39.7%\tlower=0\tsig=astra-overuse,xhigh-overuse";

describe("routing audit history", () => {
  it("parses complete and older entries, deduplicates, and ignores malformed lines", () => {
    const history = parseRoutingAuditHistory(
      [latest, "partial", old.replace("42.7%", "Infinity"), old, old, ""].join("\r\n"),
      "# コマンダー委譲ルーティング指針（v1.2）\n\nPolicy contents.",
    );
    expect(history).toEqual({
      policyVersion: "v1.2",
      snapshots: [
        {
          timestamp: "2026-12-04T03:26:07.000Z",
          version: "v1.0",
          total: 232,
          astra: 42.7,
          xhighBad: 20.9,
          solMedBad: 5.1,
          short: undefined,
          lower: undefined,
          findingsSignature: "astra-overuse",
        },
        {
          timestamp: "2026-12-05T00:00:04.000Z",
          version: "v1.2",
          total: 240,
          astra: 41.2,
          xhighBad: 20.9,
          solMedBad: 5.1,
          short: 39.7,
          lower: 0,
          findingsSignature: "astra-overuse,xhigh-overuse",
        },
      ],
    });
  });

  it.effect("reports missing files as empty and returns only parsed diagnostics", () =>
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "routing-audit-"))),
        (directory) =>
          Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true })),
      );
      const read = readRoutingAuditHistory().pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
      expect(yield* read).toEqual({ policyVersion: null, snapshots: [] });
      const config = NodePath.join(home, ".config", "agent-routing");
      const auditFile = NodePath.join(config, "audit-history.log");
      const policyFile = NodePath.join(config, "POLICY.md");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(config, { recursive: true });
        await NodeFSP.writeFile(auditFile, "x".repeat(130 * 1024) + "\n" + latest + "\n");
        await NodeFSP.writeFile(policyFile, "# Policy (v1.4)\n");
      });
      expect(yield* read).toMatchObject({ policyVersion: "v1.4", snapshots: [{ total: 240 }] });
      if ((yield* HostProcess.Platform) !== "win32") {
        yield* Effect.promise(async () => {
          await NodeFSP.rm(auditFile);
          await NodeFSP.symlink(policyFile, auditFile);
        });
        const failure = yield* Effect.flip(read);
        expect(failure.detail).toBe("Unable to read routing audit history.");
      }
    }),
  );
});
