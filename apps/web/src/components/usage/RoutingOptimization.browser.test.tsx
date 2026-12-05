import {
  ProviderDriverKind,
  ProviderInstanceId,
  type RoutingAuditHistory,
  type ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { QuotaHealthButton } from "../sidebar/SidebarQuotaHealth";
import { SidebarMenu, SidebarMenuItem, SidebarProvider } from "../ui/sidebar";
import { RoutingAuditTrend } from "./RoutingOptimization";
import { UsagePage } from "./UsagePage";

vi.mock(import("../../state/usage"), async (importOriginal) => {
  const actual = await importOriginal();
  const { EnvironmentId } = await import("@t3tools/contracts");
  const environments = [
    {
      environmentId: EnvironmentId.make("local"),
      label: "Local",
      isPending: false,
      canReadDiagnostics: false,
      accessRequests: [],
      isConnected: true,
      error: null,
      summary: null,
    },
  ];
  return {
    ...actual,
    useUsage: () => ({
      environments,
      selectedEnvironments: environments,
      merged: actual.mergeAnsweredUsage(environments),
      isPending: false,
      isPartial: false,
      shown: null,
      refresh: async () => {},
    }),
  };
});

const checkedAt = "2026-12-05T00:00:00.000Z";
const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: "test",
  checkedAt,
  models: [{ slug: "gpt-6.2-sol", name: "Sol", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt,
    windows: [{ id: "primary", label: "Session", kind: "session", usedPercent: 90 }],
  },
};

function QuotaButtonHarness() {
  const navigate = useNavigate();
  return (
    <SidebarProvider>
      <SidebarMenu>
        <SidebarMenuItem>
          <QuotaHealthButton
            providers={[provider]}
            onOpen={() => void navigate({ to: "/usage" })}
          />
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarProvider>
  );
}

describe("routing optimization", () => {
  it("shows a compact quota button, exposes recommendations on hover and opens Usage", async () => {
    await using screen = await render(<QuotaButtonHarness />);
    const button = screen.getByRole("button", { name: "Usage and routing health" });
    expect(
      button.element().querySelector("[data-quota-health]")?.getAttribute("data-quota-health"),
    ).toBe("conserving");
    await button.hover();
    await expect.element(page.getByText("Quota is getting low")).toBeVisible();
    await expect.element(page.getByText("10% left")).toBeVisible();
    await expect.element(page.getByText("gpt-6.2-sol · Codex").first()).toBeVisible();
    await button.click();
    expect(screen.router?.state.location.pathname).toBe("/usage");
  });

  it("shows the audit totals, historical direction and percentage-point changes", async () => {
    const history: RoutingAuditHistory = {
      policyVersion: "v1.2",
      snapshots: [
        {
          timestamp: "2026-12-04T00:00:00.000Z",
          version: "v1.1",
          total: 232,
          astra: 42.7,
          xhighBad: 21,
          solMedBad: 5.1,
          short: 41.4,
          lower: 0,
          findingsSignature: "",
        },
        {
          timestamp: checkedAt,
          version: "v1.2",
          total: 240,
          astra: 41.2,
          xhighBad: 20.9,
          solMedBad: 5.1,
          short: 39.7,
          lower: 0,
          findingsSignature: "",
        },
      ],
    };
    await using screen = await render(<RoutingAuditTrend history={history} />);
    await expect.element(screen.getByText("Routing policy v1.2")).toBeVisible();
    await expect.element(screen.getByText(/240 audited delegations/)).toBeVisible();
    await expect.element(screen.getByText("41.2%")).toBeVisible();
    await expect.element(screen.getByText(/Δ .*1\.5 pp/)).toBeVisible();
    await expect.element(screen.getByText(/Δ .*1\.7 pp/)).toBeVisible();
    expect(screen.getByText(/Δ .*1\.5 pp/).element().className).toContain("text-success");
    await screen.rerender(<RoutingAuditTrend history={{ policyVersion: null, snapshots: [] }} />);
    await expect.element(screen.getByText("No routing audit history yet")).toBeVisible();
  });

  it("keeps the routing card on its own tab, out of the Limits view", async () => {
    localStorage.removeItem("t3code:usage-page-preferences:v1");
    await using _screen = await render(<UsagePage />, { router: "/usage" });
    const usage = page.getByRole("dialog", { name: "Usage" });
    await expect.element(usage.getByRole("button", { name: "Refresh limits" })).toBeVisible();
    await expect
      .element(usage.getByRole("region", { name: "Automatic routing and trends" }))
      .not.toBeInTheDocument();
  });

  it("shows the routing card on the Routing tab without diagnostics access", async () => {
    localStorage.setItem(
      "t3code:usage-page-preferences:v1",
      JSON.stringify({ metric: "routing", windowDays: 30 }),
    );
    await using _screen = await render(<UsagePage />, { router: "/usage" });
    const usage = page.getByRole("dialog", { name: "Usage" });
    await expect
      .element(usage.getByRole("region", { name: "Automatic routing and trends" }))
      .toBeVisible();
    await expect.element(usage.getByRole("button", { name: "Refresh limits" })).toBeVisible();
    await expect.element(usage.getByText("Quota data unavailable")).toBeVisible();
    await expect.element(usage.getByText("Loading routing audit…")).not.toBeInTheDocument();
  });
});
