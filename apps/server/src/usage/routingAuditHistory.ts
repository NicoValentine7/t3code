// @effect-diagnostics nodeBuiltinImport:off - Node exposes O_NOFOLLOW and O_NONBLOCK for safe diagnostic reads.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  type RoutingAuditHistory,
  type RoutingAuditSnapshot,
  UsageReadError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const MAX_SNAPSHOTS = 24;
const VERSION = /^v\d{1,6}(?:\.\d{1,6}){1,3}$/;

function percent(value: string | undefined) {
  if (!value || !/^\d{1,3}(?:\.\d+)?%$/.test(value)) return undefined;
  const result = Number(value.slice(0, -1));
  return result <= 100 ? result : undefined;
}

function count(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const result = Number(value);
  return Number.isSafeInteger(result) ? result : undefined;
}

export function parseRoutingAuditHistory(history: string, policy: string): RoutingAuditHistory {
  const snapshots = new Map<string, RoutingAuditSnapshot>();
  for (const line of history.split(/\r?\n/)) {
    const [timestamp, version, ...fields] = line.split("\t");
    if (!timestamp || !version || !VERSION.test(version)) continue;
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)) continue;
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time)) continue;
    const values = new Map(
      fields.map((field) => {
        const separator = field.indexOf("=");
        return [field.slice(0, separator), field.slice(separator + 1)] as const;
      }),
    );
    const total = count(values.get("total"));
    const astra = percent(values.get("astra"));
    const xhighBad = percent(values.get("xhigh_bad"));
    const solMedBad = percent(values.get("sol_med_bad"));
    if (
      total === undefined ||
      astra === undefined ||
      xhighBad === undefined ||
      solMedBad === undefined
    )
      continue;
    const short = percent(values.get("short"));
    const lower = count(values.get("lower"));
    const rawSignature = values.get("sig") ?? "";
    const findingsSignature = /^[a-z0-9,-]{0,512}$/.test(rawSignature) ? rawSignature : "";
    const iso = DateTime.formatIso(DateTime.makeUnsafe(time));
    snapshots.set(`${iso}\t${version}`, {
      timestamp: iso,
      version,
      total,
      astra,
      xhighBad,
      solMedBad,
      short,
      lower,
      findingsSignature,
    });
  }
  return {
    policyVersion:
      /^#\s[^\r\n]*[（(](v\d{1,6}(?:\.\d{1,6}){1,3})[）)]\s*$/m.exec(policy)?.[1] ?? null,
    snapshots: [...snapshots.values()]
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(-MAX_SNAPSHOTS),
  };
}

async function readBoundedText(file: string, limit: number, tail = false) {
  try {
    // Refuse special files and final-component symlinks before reading host-local diagnostics.
    await using handle = await NodeFSP.open(
      file,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | (NodeFS.constants.O_NOFOLLOW ?? 0),
    );
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("Expected a regular file");
    const start = tail ? Math.max(0, stat.size - limit) : 0;
    const buffer = Buffer.alloc(Math.min(limit, stat.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const contents = buffer.toString("utf8", 0, bytesRead);
    const firstNewline = contents.indexOf("\n");
    return start > 0 ? (firstNewline === -1 ? "" : contents.slice(firstNewline + 1)) : contents;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      return "";
    throw error;
  }
}

export const readRoutingAuditHistory = Effect.fn("readRoutingAuditHistory")(function* () {
  const home = yield* HostProcess.HomeDirectory;
  const directory = NodePath.join(home, ".config", "agent-routing");
  return yield* Effect.tryPromise({
    try: async () => {
      const [history, policy] = await Promise.all([
        readBoundedText(NodePath.join(directory, "audit-history.log"), 128 * 1024, true),
        readBoundedText(NodePath.join(directory, "POLICY.md"), 16 * 1024),
      ]);
      return parseRoutingAuditHistory(history, policy);
    },
    catch: () =>
      new UsageReadError({ reason: "scanFailed", detail: "Unable to read routing audit history." }),
  });
});
