import { CommanderJob } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { inspectCommanderPlan, ownedPathsOverlap } from "./CommanderPlan.ts";
import { testRouting } from "./CommanderRouting.testkit.ts";

const decodeJob = Schema.decodeUnknownSync(CommanderJob);
const node = (id: string, dependsOn: string[], ownedPaths: string[], tier = "tier-m") => ({
  id,
  goal: `goal ${id}`,
  deliverable: `deliverable ${id}`,
  dependsOn,
  ownedPaths,
  tier,
});
const job = (nodes: ReturnType<typeof node>[], ownershipConflict?: "serialize" | "reject") =>
  decodeJob({
    id: "job",
    request: "request",
    nodes,
    ...(ownershipConflict ? { ownershipConflict } : {}),
  });

describe("inspectCommanderPlan", () => {
  it("groups independent nodes into one wave and puts dependents after them", () => {
    const result = inspectCommanderPlan(
      job([
        node("a", [], ["apps/a/"]),
        node("b", [], ["apps/b/"]),
        node("c", ["a", "b"], ["apps/c/"]),
      ]),
      testRouting,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.waves).toEqual([["a", "b"], ["c"]]);
    expect(result.plan.serialized).toEqual([]);
  });

  it("reports a dependency cycle with its path", () => {
    const result = inspectCommanderPlan(
      job([node("a", ["c"], ["x"]), node("b", ["a"], ["y"]), node("c", ["b"], ["z"])]),
      testRouting,
    );
    expect(result).toEqual({ ok: false, issues: [{ type: "cycle", path: ["a", "c", "b", "a"] }] });
    expect(inspectCommanderPlan(job([node("a", ["a"], ["x"])]), testRouting)).toEqual({
      ok: false,
      issues: [{ type: "cycle", path: ["a", "a"] }],
    });
  });

  it("rejects duplicate ids, unknown dependencies and tiers, and direct-only tiers", () => {
    const result = inspectCommanderPlan(
      job([
        node("a", ["missing"], ["x"]),
        node("a", [], ["y"]),
        node("b", [], ["z"], "tier-unknown"),
        node("c", [], ["w"], "tier-0"),
      ]),
      testRouting,
    );
    expect(result).toEqual({
      ok: false,
      issues: [
        { type: "duplicate-node", nodeId: "a" },
        { type: "unknown-dependency", nodeId: "a", dependsOn: "missing" },
        { type: "unknown-tier", nodeId: "b", tier: "tier-unknown" },
        { type: "direct-tier", nodeId: "c", tier: "tier-0" },
      ],
    });
  });

  it("serializes unordered nodes that write overlapping paths, in declaration order", () => {
    const result = inspectCommanderPlan(
      job([node("a", [], ["apps/server/**"]), node("b", [], ["apps/server/src/x.ts"])]),
      testRouting,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.serialized).toEqual([
      { before: "a", after: "b", paths: ["apps/server/**", "apps/server/src/x.ts"] },
    ]);
    expect(result.plan.waves).toEqual([["a"], ["b"]]);
  });

  it("rejects overlapping writers when the job asks for it, but allows already ordered ones", () => {
    expect(
      inspectCommanderPlan(
        job([node("a", [], ["docs/"]), node("b", [], ["./docs/a.md"])], "reject"),
        testRouting,
      ),
    ).toEqual({
      ok: false,
      issues: [
        { type: "ownership-conflict", nodeIds: ["a", "b"], paths: ["docs/", "./docs/a.md"] },
      ],
    });
    const ordered = inspectCommanderPlan(
      job([node("a", [], ["docs/"]), node("b", ["a"], ["docs/a.md"])], "reject"),
      testRouting,
    );
    expect(ordered.ok).toBe(true);
  });

  it("matches paths by directory, not by string prefix", () => {
    expect(ownedPathsOverlap("apps/server", "apps/server-tools/a.ts")).toBe(false);
    expect(ownedPathsOverlap("apps/server", "apps/server/a.ts")).toBe(true);
    expect(ownedPathsOverlap(".", "anything")).toBe(true);
    expect(ownedPathsOverlap("a.ts", "a.ts")).toBe(true);
  });
});
