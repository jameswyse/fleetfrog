import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

import {
  CurrentCaller,
  Denied,
  ProjectsUnavailable,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";

import { httpStorage } from "../persistence/storageFailure.ts";
import { mobileAccount, mobileUnauthorized, signedInHeaders } from "./mobileSessions.ts";

import type { Schema } from "effect";

const headers = { "cache-control": "no-store" };

export const mobileNotFound = HttpServerResponse.empty({ status: 404, headers });

export function readMobile<E, R>(
  query: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return Effect.gen(function* () {
    const account = yield* mobileAccount;

    if (!account) {
      return yield* mobileUnauthorized;
    }

    const response = yield* query.pipe(
      Effect.provideService(CurrentCaller, {
        _tag: "Owner",
        owner: account.owner,
        role: account.role,
        projects: Effect.succeed("all" as const),
        history: Effect.succeed("all" as const),
        write: Effect.fail(new Denied()),
      }),
    );

    return response.status < 400
      ? HttpServerResponse.setHeaders(response, {
          ...signedInHeaders(account.expiresAt),
          ...response.headers,
        })
      : response;
  }).pipe(
    httpStorage,
    Effect.catchIf(
      (error) => error instanceof Denied,
      () => Effect.succeed(mobileNotFound),
    ),
    Effect.catchIf(
      (error) => error instanceof ProjectsUnavailable || error instanceof SearchTimeout,
      () => Effect.succeed(HttpServerResponse.empty({ status: 503, headers })),
    ),
  );
}

export function readMobileJson<A, E, R>(
  schema: Schema.ConstraintCodec<A, unknown, unknown>,
  query: Effect.Effect<NoInfer<A> | null, E, R>,
) {
  const encode = HttpServerResponse.schemaJson(schema);

  return readMobile(
    Effect.flatMap(query, (data) =>
      data === null ? Effect.succeed(mobileNotFound) : encode(data),
    ),
  );
}
