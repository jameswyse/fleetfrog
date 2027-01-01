import { randomBytes, randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema, type Scope } from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { assert } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { owner, treeLibrary } from "../library/testTree.ts";
import { MobileLibraryEditRoutes } from "./mobileLibraryEdits.ts";
import { MobileLibraryRoutes } from "./mobileLibraryRoutes.ts";
import { mobileSessionHash } from "./mobileSessions.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const secureOrigin = "https://pond.example.test";
export const library = "/mobile/v1/library";

export const device = Effect.fnUntraced(function* (
  user: UserId,
  scope?: Parameters<typeof mobileSessionHash>[2],
  origin: string = secureOrigin,
) {
  const sql = yield* SqlClient.SqlClient;
  const secret = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const now = yield* DateTime.now;
  const created = DateTime.formatIso(now);
  const expires = DateTime.formatIso(DateTime.add(now, { days: 30 }));
  yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at,device_id,device_label)
    values (${mobileSessionHash(origin, secret, scope)},${user},${created},${expires},${id},'Phone')`;

  return { id, secret };
});

export const setup = Effect.gen(function* () {
  const context = yield* Effect.context<Layer.Success<typeof treeLibrary>>();

  const routes = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(Layer.merge(MobileLibraryRoutes, MobileLibraryEditRoutes), {
        disableLogger: true,
      }),
    ),
    (server) => Effect.promise(() => server.dispose()),
  );

  const signedIn = yield* device(owner);

  const request = (
    path: string,
    init?: RequestInit,
    secret: string | null = signedIn.secret,
    origin = secureOrigin,
  ) =>
    Effect.promise(() => {
      const headers = new Headers(init?.headers);
      headers.set("host", "pond.example.test");
      headers.set("x-forwarded-proto", new URL(origin).protocol.slice(0, -1));

      if (secret) {
        headers.set("authorization", "Bearer " + secret);
      }

      return routes.handler(new Request(origin + path, { ...init, headers }), context);
    });

  return { request, signedIn };
});

export const run = <A, E>(
  body: () => Effect.Effect<A, E, Scope.Scope | Layer.Success<typeof treeLibrary>>,
) => liveEffect(() => body().pipe(Effect.provide(treeLibrary)));

export const readJson = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Effect.fnUntraced(function* (response: Response) {
    assert.equal(response.status, 200);
    assert(response.headers.get("fleetfrog-expires-at"));

    return yield* Schema.decodeUnknownEffect(schema)(yield* Effect.promise(() => response.json()));
  });

export const assertUnavailable = Effect.fnUntraced(function* (response: Response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(
    yield* Effect.promise(() => response.text()),
    '{"reason":"LibraryItemUnavailable"}',
  );
});

export const itemDetails = (id: string) => `${library}/items/${id}`;

export const postJson = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
