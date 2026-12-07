import { describe, expect, it } from "vite-plus/test";

import {
  decodeCommanderRouting,
  executionCandidates,
  resolveExecutionTarget,
} from "./CommanderRouting.ts";
import { testRouting } from "./CommanderRouting.testkit.ts";

const companyPc = "354ffe7c-dd8a-4248-9d75-38352cd30dac";
const none = { exhausted: new Set<string>(), running: new Map<string, number>() };
const brief = (tierId: string) =>
  executionCandidates(testRouting, tierId).map(
    (target) =>
      `${target.provider}/${target.model}/${target.effort}${target.environment ? `@${target.environment}` : ""}`,
  );

describe("executionCandidates", () => {
  it("follows a Codex tier with the failover chain: Gemini Carbon, then Claude on 20PCM-11", () => {
    expect(brief("tier-m")).toEqual([
      "codex/gpt-6.2-sol/high",
      "antigravity/gemini-4-carbon/high",
      "claudeAgent/claude-opus-5-5/high@20PCM-11",
    ]);
    const [codex, , claude] = executionCandidates(testRouting, "tier-m");
    expect(codex?.options).toEqual({ serviceTier: "priority" });
    expect(claude?.t3EnvironmentId).toBe(companyPc);
    expect(claude?.failoverStep).toBe(2);
  });

  it("clamps the inherited effort and keeps a target the tier names with the tier's own effort", () => {
    expect(brief("tier-l")).toEqual([
      "codex/gpt-6.2-sol/xhigh",
      "antigravity/gemini-4-carbon/high",
      "claudeAgent/claude-opus-5-5/high@20PCM-11",
    ]);
  });

  it("never sends UI work to Codex and keeps Claude on the company PC", () => {
    const ui = executionCandidates(testRouting, "tier-ui");
    expect(ui.map((target) => target.provider)).toEqual(["claudeAgent", "claudeAgent"]);
    expect(ui.every((target) => target.t3EnvironmentId === companyPc)).toBe(true);
    expect(executionCandidates(testRouting, "tier-0")).toEqual([]);
    expect(executionCandidates(testRouting, "tier-unknown")).toEqual([]);
  });
});

describe("resolveExecutionTarget", () => {
  it("fails over to the next candidate when Codex's limit ran out or its slots are full", () => {
    const exhausted = resolveExecutionTarget(testRouting, "tier-s", {
      ...none,
      exhausted: new Set(["codex"]),
    });
    expect(exhausted).toMatchObject({
      type: "target",
      target: { provider: "antigravity", model: "gemini-4-carbon" },
    });
    const full = resolveExecutionTarget(testRouting, "tier-s", {
      ...none,
      running: new Map([["codex", 3]]),
    });
    expect(full).toMatchObject({ type: "target", target: { provider: "antigravity" } });
    const both = resolveExecutionTarget(testRouting, "tier-s", {
      exhausted: new Set(["codex", "antigravity"]),
      running: new Map(),
    });
    expect(both).toMatchObject({
      type: "target",
      target: { provider: "claudeAgent", environment: "20PCM-11" },
    });
  });

  it("waits when every usable provider is full and gives up when every limit ran out", () => {
    expect(
      resolveExecutionTarget(testRouting, "tier-ui", {
        ...none,
        running: new Map([["claudeAgent", 4]]),
      }),
    ).toEqual({ type: "wait" });
    expect(
      resolveExecutionTarget(testRouting, "tier-s", {
        exhausted: new Set(["codex", "antigravity", "claudeAgent"]),
        running: new Map(),
      }),
    ).toEqual({ type: "unavailable" });
  });
});

describe("decodeCommanderRouting", () => {
  it("rejects data from an unknown schema version", () => {
    expect(() => decodeCommanderRouting({ ...testRouting, schema_version: 2 })).toThrow();
  });
});
