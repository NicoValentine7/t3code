import { CommanderJob, CommanderNodeId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { CommanderDispatchState } from "./CommanderDispatcher.ts";
import { inspectCommanderPlan } from "./CommanderPlan.ts";
import { testRouting } from "./CommanderRouting.testkit.ts";

const decodeJob = Schema.decodeUnknownSync(CommanderJob);
const N = CommanderNodeId.make;
const node = (id: string, dependsOn: string[], ownedPaths: string[], tier = "tier-m") => ({
  id,
  goal: `goal ${id}`,
  deliverable: `deliverable ${id}`,
  dependsOn,
  ownedPaths,
  tier,
});
const dispatchFor = (nodes: ReturnType<typeof node>[], exhaustedProviders: string[] = []) => {
  const inspection = inspectCommanderPlan(
    decodeJob({ id: "job", request: "r", nodes }),
    testRouting,
  );
  if (!inspection.ok) throw new Error(JSON.stringify(inspection.issues));
  return new CommanderDispatchState(inspection.plan, testRouting, { exhaustedProviders });
};
const ok = { type: "succeeded", summary: "done" } as const;

describe("CommanderDispatchState", () => {
  it("launches both independent nodes together and the dependent only after both succeed", () => {
    const dispatch = dispatchFor([
      node("a", [], ["a/"]),
      node("b", [], ["b/"]),
      node("c", ["a", "b"], ["c/"]),
    ]);
    const first = dispatch.launchReady();
    expect(first.map((launch) => launch.nodeId)).toEqual(["a", "b"]);
    expect(dispatch.status(N("c"))).toBe("blocked");
    expect(dispatch.report(N("a"), first[0]!.attempt, ok)).toBe(true);
    expect(dispatch.launchReady()).toEqual([]);
    dispatch.report(N("b"), first[1]!.attempt, ok);
    expect(dispatch.launchReady().map((launch) => launch.nodeId)).toEqual(["c"]);
  });

  it("runs nodes serialized for shared paths one after the other, even when the first fails", () => {
    const dispatch = dispatchFor([node("a", [], ["src/"]), node("b", [], ["src/x.ts"])]);
    const [a] = dispatch.launchReady();
    expect(a?.nodeId).toBe("a");
    expect(dispatch.status(N("b"))).toBe("blocked");
    dispatch.report(N("a"), a!.attempt, { type: "failed", summary: "boom" });
    expect(dispatch.launchReady().map((launch) => launch.nodeId)).toEqual(["b"]);
  });

  it("moves a node to the next candidate when its provider's limit runs out", () => {
    const dispatch = dispatchFor([node("a", [], ["a/"]), node("b", [], ["b/"])]);
    const [a, b] = dispatch.launchReady();
    expect([a?.target.provider, b?.target.provider]).toEqual(["codex", "codex"]);
    dispatch.report(N("a"), a!.attempt, { type: "quota-exhausted", summary: "limit" });
    const [retry] = dispatch.launchReady();
    expect(retry).toMatchObject({
      nodeId: "a",
      target: { provider: "antigravity", model: "gemini-4-carbon" },
    });
    expect(retry!.attempt).not.toBe(a!.attempt);
  });

  it("spills over to the next provider when Codex has no free slot", () => {
    const nodes = ["a", "b", "c", "d"].map((id) => node(id, [], [`${id}/`]));
    const launches = dispatchFor(nodes).launchReady();
    expect(launches.map((launch) => launch.target.provider)).toEqual([
      "codex",
      "codex",
      "codex",
      "antigravity",
    ]);
  });

  it("fails a node when every candidate's limit is gone and cancels what needed it", () => {
    const dispatch = dispatchFor(
      [node("a", [], ["a/"]), node("b", ["a"], ["b/"])],
      ["codex", "antigravity", "claudeAgent"],
    );
    expect(dispatch.launchReady()).toEqual([]);
    expect(dispatch.status(N("a"))).toBe("failed");
    expect(dispatch.status(N("b"))).toBe("cancelled");
    expect(dispatch.takeAggregate()?.status).toBe("failed");
  });

  it("restarts a running node on correction and ignores the old run's report", () => {
    const dispatch = dispatchFor([node("a", [], ["a/"])]);
    const [first] = dispatch.launchReady();
    expect(dispatch.amend(N("a"), { goal: "corrected goal" })).toEqual({
      applied: true,
      stop: ["a"],
    });
    expect(dispatch.amend(N("a"), { tier: "tier-0" }).applied).toBe(false);
    const [second] = dispatch.launchReady();
    expect(second?.node.goal).toBe("corrected goal");
    expect(dispatch.report(N("a"), first!.attempt, ok)).toBe(false);
    expect(dispatch.status(N("a"))).toBe("running");
    expect(dispatch.report(N("a"), second!.attempt, ok)).toBe(true);
  });

  it("cancels a node with its dependents and aggregates exactly once", () => {
    const dispatch = dispatchFor([
      node("a", [], ["a/"]),
      node("b", [], ["b/"]),
      node("c", ["b"], ["c/"]),
    ]);
    const [a, b] = dispatch.launchReady();
    expect(dispatch.cancel(N("b"))).toEqual(["b"]);
    expect(dispatch.status(N("c"))).toBe("cancelled");
    expect(dispatch.report(N("b"), b!.attempt, ok)).toBe(false);
    expect(dispatch.takeAggregate()).toBeUndefined();
    dispatch.report(N("a"), a!.attempt, ok);
    const aggregate = dispatch.takeAggregate();
    expect(aggregate).toMatchObject({ jobId: "job", status: "partial" });
    expect(aggregate?.results.map((result) => [result.nodeId, result.status])).toEqual([
      ["a", "succeeded"],
      ["b", "cancelled"],
      ["c", "cancelled"],
    ]);
    expect(dispatch.takeAggregate()).toBeUndefined();
  });
});
