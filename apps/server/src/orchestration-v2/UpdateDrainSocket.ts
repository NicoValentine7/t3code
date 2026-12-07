// @effect-diagnostics nodeBuiltinImport:off -- this transport owns a Unix HTTP socket and verifies its POSIX permissions.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type { UpdateDrainRequest, UpdateDrainReply } from "./UpdateDrain.ts";

class UpdateDrainSocketError extends Schema.TaggedError<UpdateDrainSocketError>()(
  "UpdateDrainSocketError",
  { reason: Schema.String },
) {}

const isUpdateDrainSocketError = Schema.is(UpdateDrainSocketError);

// The desktop server and guardian run as one OS user. The control socket is never on a TCP listener.
export const openUpdateDrainSocket = Effect.fn("openUpdateDrainSocket")(function* <E>(
  stateDir: string,
  handle: (request: UpdateDrainRequest) => Effect.Effect<UpdateDrainReply, E>,
) {
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const dir = await NodeFSP.lstat(stateDir);
        if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0)
          throw new UpdateDrainSocketError({ reason: "insecure-directory" });
        const path = NodePath.join(stateDir, `update-drain-${process.pid}.sock`);
        if (Buffer.byteLength(path) >= 104)
          throw new UpdateDrainSocketError({ reason: "path-too-long" });
        const server = NodeHttp.createServer({ maxHeaderSize: 4096 }, (req, res) => {
          const send = (status: number, body: object) => {
            res.writeHead(status, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
              Connection: "close",
            });
            res.end(JSON.stringify(body));
          };
          const operation = req.url?.slice(1);
          const updateId = req.headers["x-t3-update-id"];
          const generation = req.headers["x-t3-generation"];
          const lease = req.headers["x-t3-lease"];
          if (
            req.method !== "POST" ||
            (operation !== "prepare" && operation !== "abort" && operation !== "status") ||
            typeof updateId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              updateId,
            ) ||
            typeof generation !== "string" ||
            !/^[a-zA-Z0-9._+-]{1,128}$/.test(generation) ||
            (lease !== undefined && typeof lease !== "string") ||
            (operation !== "prepare" && !lease)
          ) {
            send(400, { error: "invalid-request", ready: false });
            return;
          }
          void run(handle({ operation, updateId, generation, lease })).then(
            (reply) => send(reply.phase === "conflict" ? 409 : 200, reply),
            () => send(503, { error: "readiness-unavailable", ready: false }),
          );
        });
        server.requestTimeout = 5000;
        server.headersTimeout = 5000;
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(path, () => {
            server.off("error", reject);
            resolve();
          });
        });
        try {
          await NodeFSP.chmod(path, 0o600);
          return server;
        } catch (cause) {
          server.close();
          throw cause;
        }
      },
      catch: (cause) =>
        isUpdateDrainSocketError(cause)
          ? cause
          : new UpdateDrainSocketError({ reason: "socket-open-failed" }),
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
  );
});
