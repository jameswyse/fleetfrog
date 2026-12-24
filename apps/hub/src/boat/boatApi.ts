import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";

import type { Sandbox, SandboxReading } from "@fleetfrog/protocol/domain/boat";

const api = "https://boat.dev/api/v1";

const Listed = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  awakeSince: Schema.NullOr(Schema.DateTimeUtcFromString),
  cost: Schema.Struct({ dollars: Schema.Finite }),
});

const SandboxPage = Schema.Struct({
  sandboxes: Schema.Array(Listed),
  pageInfo: Schema.Struct({ nextCursor: Schema.NullOr(Schema.String) }),
});

const Costs = Schema.Struct({ since: Schema.DateTimeUtcFromString, dollars: Schema.Finite });

const readRefusal = HttpClientResponse.schemaBodyJson(
  Schema.Struct({ code: Schema.Literals(["api_key_expired", "api_key_action_forbidden"]) }),
);

const refusals = {
  api_key_expired: "This Boat key has expired. Create a new one.",
  api_key_action_forbidden:
    "Boat doesn't let this key read sandboxes and their cost. Create one with the sandbox.read action.",
};

const refuse = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const { status, headers } = response;

  if (status === 401) {
    return yield* tokenRejected(
      "Boat doesn't accept this key. It may be incomplete or revoked, so create a new one.",
    );
  }

  if (status === 403) {
    const refusal = yield* Effect.option(readRefusal(response));

    return yield* tokenRejected(
      Option.isSome(refusal)
        ? refusals[refusal.value.code]
        : "Boat refused this key. Check the key and its organisation on Boat.",
    );
  }

  if (status === 429) {
    const seconds = Number(headers["retry-after"]);

    return yield* rateLimited(
      "Boat",
      seconds > 0 ? Duration.seconds(seconds) : Duration.minutes(1),
    );
  }

  return yield* unavailable(`Boat couldn't answer (status ${status}).`);
});

const ask = Effect.fn("BoatApi.ask")(function* <Answer extends Schema.Constraint>(
  key: string,
  path: string,
  query: Readonly<Record<string, string>>,
  answer: Answer,
) {
  const response = yield* callService(
    "Boat",
    key,
    HttpClientRequest.get(api + path, { urlParams: query }),
  );

  if (response.status !== 200) {
    return yield* refuse(response);
  }

  return yield* HttpClientResponse.schemaBodyJson(answer)(response).pipe(
    Effect.mapError(() => unavailable("Boat's answer wasn't one the hub understands.")),
  );
});

const readAwake = Effect.fnUntraced(function* (key: string) {
  const awake: Array<Sandbox> = [];
  let cursor: string | null = null;

  do {
    const { sandboxes, pageInfo }: typeof SandboxPage.Type = yield* ask(
      key,
      "/sandboxes",
      {
        state: "!archived",
        include: "cost,awakeSince",
        orderBy: "awakeSince",
        sort: "asc",
        limit: "200",
        ...(cursor !== null && { cursor }),
      },
      SandboxPage,
    );

    for (const { id, name, awakeSince, cost } of sandboxes) {
      if (awakeSince !== null) {
        awake.push({ id, name, awakeSince, dollarsThisMonth: cost.dollars });
      }
    }

    cursor = pageInfo.nextCursor;
  } while (cursor !== null);

  return awake;
});

export const readSandboxes = Effect.fn("BoatApi.readSandboxes")(function* (key: string) {
  const [awake, { since, dollars }] = yield* Effect.all(
    [readAwake(key), ask(key, "/sandboxes/costs", {}, Costs)],
    { concurrency: 2 },
  );

  return {
    readAt: yield* DateTime.now,
    awake,
    monthStart: since,
    dollarsThisMonth: dollars,
  } satisfies SandboxReading;
}, giveUpAfter20Seconds("Boat"));
