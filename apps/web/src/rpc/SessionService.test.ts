import { Effect, Layer } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { SessionService } from "./SessionService.ts";

const refreshedThrough = (answer: () => Response | null) => {
  const client = HttpClient.make((request) => {
    const response = answer();

    return response === null
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  }).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  return SessionService.use((session) => session.refresh()).pipe(
    Effect.provide(
      SessionService.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
    ),
  );
};

const refused = (status: number, headers: HeadersInit = {}) =>
  refreshedThrough(() => new Response(null, { status, headers }));

test(
  "the hub is away while a proxy or the starting page answers for it",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal((yield* refused(502)).hubAway, true);
      assert.equal((yield* refused(503)).hubAway, true);
      assert.equal((yield* refused(503, { "x-fleetfrog-hub": "starting" })).hubAway, true);
    }),
  ),
);

test(
  "the hub isn't away when it answers with an error or the connection is lost",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal((yield* refused(503, { "x-fleetfrog-hub": "ready" })).hubAway, false);
      assert.equal((yield* refused(429)).hubAway, false);
      assert.equal((yield* refreshedThrough(() => null)).hubAway, false);
    }),
  ),
);
