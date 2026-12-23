import { createServer } from "node:net";

import { NodeHttpServerRequest } from "@effect/platform-node";
import { Effect, FileSystem, Option, Schema } from "effect";
import { Headers } from "effect/http";

import type { Server } from "node:http";
import type { Socket } from "node:net";

import type { HttpServerRequest } from "effect/http";

import type { TailscaleIdentity } from "@fleetfrog/protocol/dashboard/auth";

export const hostPattern = /^[\w.:[\]-]+$/u;

const serveConnections = new WeakSet<Socket>();

export class ServeSocketError extends Schema.TaggedError<
  ServeSocketError,
  { readonly brand: unique symbol }
>()("ServeSocketError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

export const listenOnServeSocket = Effect.fnUntraced(function* (server: Server, path: string) {
  const fs = yield* FileSystem.FileSystem;

  const isSocket = yield* fs.lstat(path).pipe(
    Effect.map(({ type }) => type === "Socket"),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
    Effect.mapError((cause) => new ServeSocketError({ path, cause })),
  );

  if (isSocket) {
    yield* fs
      .remove(path, { force: true })
      .pipe(Effect.mapError((cause) => new ServeSocketError({ path, cause })));
  }

  yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>, ServeSocketError>((resume) => {
      const listener = createServer((socket) => {
        serveConnections.add(socket);
        server.emit("connection", socket);
      });

      const onError = (cause: Error) => resume(Effect.fail(new ServeSocketError({ path, cause })));

      listener.once("error", onError);
      listener.listen(path, () => {
        listener.off("error", onError);
        resume(Effect.succeed(listener));
      });
    }),
    (listener) => Effect.sync(() => listener.close()),
  );
  yield* Effect.logInfo(`Listening for Tailscale Serve on ${path}`);
});

function fromServe(request: HttpServerRequest.HttpServerRequest) {
  return serveConnections.has(NodeHttpServerRequest.toIncomingMessage(request).socket);
}

export function requestHost(request: HttpServerRequest.HttpServerRequest): Option.Option<string> {
  return Headers.get(request.headers, fromServe(request) ? "x-forwarded-host" : "host");
}

export function clientAddress(request: HttpServerRequest.HttpServerRequest): Option.Option<string> {
  return Headers.get(request.headers, "x-forwarded-for").pipe(
    Option.map((addresses) => addresses.slice(addresses.lastIndexOf(",") + 1).trim()),
    Option.orElse(() => request.remoteAddress),
  );
}

export function decodeHeaderWords(value: string): string {
  const joined = value.replaceAll(/\?=\s+=\?/gu, "?==?");

  return joined.replaceAll(/=\?utf-8\?q\?([^?]*)\?=/giu, (_, encoded: string) => {
    const bytes = encoded
      .replaceAll("_", " ")
      .split(/(=[0-9A-F]{2})/iu)
      .flatMap((part) =>
        /^=[0-9A-F]{2}$/iu.test(part)
          ? [Number.parseInt(part.slice(1), 16)]
          : [...new TextEncoder().encode(part)],
      );

    return new TextDecoder().decode(new Uint8Array(bytes));
  });
}

export function tailscaleIdentity(
  request: HttpServerRequest.HttpServerRequest,
): Option.Option<TailscaleIdentity> {
  if (!fromServe(request)) {
    return Option.none();
  }

  return Headers.get(request.headers, "tailscale-user-login").pipe(
    Option.map(decodeHeaderWords),
    Option.filter((login) => login !== ""),
    Option.map((login) => ({
      login,
      name: Headers.get(request.headers, "tailscale-user-name").pipe(
        Option.map(decodeHeaderWords),
        Option.filter((name) => name !== ""),
        Option.getOrElse(() => login),
      ),
    })),
  );
}
