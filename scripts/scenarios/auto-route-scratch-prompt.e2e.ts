/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "An initial prompt from a scratch draft silently routes to the matching project without confirmation",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("enepi-terraform", {
      "AGENTS.md": "# AGENTS.md\nAmazon Connect コールセンター（エネピ）の Terraform 構成。\n",
    });
    const scratchProject = await t3.project("scenario-scratch");

    // The scenario home sits inside a Git checkout where native scratch is disabled;
    // advertise scenario-scratch as scratch so the web client treats it as No project.
    await browser.addInitScript((scratchWorkspaceRoot) => {
      const configRequests = new WeakMap<WebSocket, string>();
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === "string") {
          for (const request of [JSON.parse(data)].flat()) {
            if (request?._tag === "Request" && request.tag === "subscribeServerConfig") {
              configRequests.set(this, String(request.id));
            }
          }
        }
        return send.call(this, data);
      };
      const addEventListener = WebSocket.prototype.addEventListener;
      WebSocket.prototype.addEventListener = function (
        this: WebSocket,
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (type !== "message" || typeof listener !== "function") {
          return addEventListener.call(this, type, listener, options);
        }
        return addEventListener.call(
          this,
          type,
          (event: Event) => {
            const data = (event as MessageEvent).data;
            if (typeof data !== "string") return listener.call(this, event);
            const parsed = JSON.parse(data);
            let changed = false;
            for (const message of [parsed].flat()) {
              if (
                message?._tag !== "Chunk" ||
                String(message.requestId) !== configRequests.get(this)
              )
                continue;
              for (const value of message.values) {
                if (value.type === "snapshot") {
                  value.config.scratchWorkspaceRoot = scratchWorkspaceRoot;
                  changed = true;
                }
              }
            }
            return listener.call(
              this,
              changed ? new MessageEvent("message", { data: JSON.stringify(parsed) }) : event,
            );
          },
          options,
        );
      } as typeof WebSocket.prototype.addEventListener;
    }, scratchProject);

    await t3.open();
    const breadcrumb = screen.getByRole("navigation", "Thread breadcrumb");
    await expect(breadcrumb).toContainText("No project", { timeout: 30_000 });

    const composer = screen.getByTestId("composer-editor");
    await composer.fill("enepi-terraform の構成を確認して");
    await composer.press("Enter");

    // Without any confirmation dialog, the new thread lands under enepi-terraform.
    await expect(screen.getByText("enepi-terraform の構成を確認して")).toBeVisible({
      timeout: 30_000,
    });
    await expect(breadcrumb).toContainText("enepi-terraform", {
      timeout: 30_000,
    });
    await app.screenshot("auto-routed-to-enepi-terraform");
  },
);
