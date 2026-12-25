import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { callService } from "../connections/callService.ts";
import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";

const api = "https://boat.dev/api/v1";

const Listed = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  vcpu: Schema.Finite,
  memoryGB: Schema.Finite,
  billingMultiplier: Schema.Finite,
  awakeSince: Schema.NullOr(Schema.DateTimeUtcFromString),
  archiveAfter: Schema.NullOr(Schema.DateTimeUtcFromString),
  stoppedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  createdByApiKey: Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
  cost: Schema.Struct({ seconds: Schema.Finite, dollars: Schema.Finite }),
});
export type ListedSandbox = typeof Listed.Type;

const SandboxPage = Schema.Struct({
  sandboxes: Schema.Array(Listed),
  pageInfo: Schema.Struct({ nextCursor: Schema.NullOr(Schema.String) }),
});

const Sample = Schema.Struct({
  ts: Schema.DateTimeUtcFromMillis,
  cpuPct: Schema.Finite,
  memPct: Schema.Finite,
  diskPct: Schema.optionalKey(Schema.Finite),
  diskTotalGB: Schema.optionalKey(Schema.Finite),
});
export type Sample = typeof Sample.Type;

const Metrics = Schema.Struct({ current: Schema.NullOr(Sample) });

const Usage = Schema.Struct({
  billingMultiplier: Schema.Finite,
  seconds: Schema.Finite,
  dollars: Schema.Finite,
  deletedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  peakCpu: Schema.NullOr(Schema.Finite),
  peakMemoryBytes: Schema.NullOr(Schema.Finite),
});
export type Usage = typeof Usage.Type;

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

const list = Effect.fnUntraced(function* (key: string, query: Readonly<Record<string, string>>) {
  const listed: Array<ListedSandbox> = [];
  let cursor: string | null = null;

  do {
    const { sandboxes, pageInfo }: typeof SandboxPage.Type = yield* ask(
      key,
      "/sandboxes",
      {
        ...query,
        include: "cost,awakeSince,createdByApiKey",
        limit: "200",
        ...(cursor !== null && { cursor }),
      },
      SandboxPage,
    );

    listed.push(...sandboxes);
    cursor = pageInfo.nextCursor;
  } while (cursor !== null);

  return listed;
});

export const listSandboxes = Effect.fnUntraced(function* (key: string) {
  const now = yield* DateTime.now;

  const stoppedAfterRunningOn = (day: DateTime.Utc) =>
    list(key, { state: "archived", day: DateTime.formatIsoDateUtc(day) });

  const [notStopped, stoppedToday, stoppedYesterday, costs] = yield* Effect.all(
    [
      list(key, { state: "!archived", orderBy: "awakeSince", sort: "asc" }),
      stoppedAfterRunningOn(now),
      stoppedAfterRunningOn(DateTime.subtract(now, { days: 1 })),
      ask(key, "/sandboxes/costs", {}, Costs),
    ],
    { concurrency: "unbounded" },
  );

  return { readAt: now, notStopped, stopped: [...stoppedToday, ...stoppedYesterday], costs };
});

const askAbout = <Answer extends Schema.Constraint>(
  key: string,
  path: `${string}/${"metrics" | "usage"}`,
  query: Readonly<Record<string, string>>,
  answer: Answer,
) =>
  ask(key, `/sandboxes/${path}`, query, answer).pipe(
    Effect.timeout("5 seconds"),
    Effect.option,
    Effect.map(Option.getOrNull),
  );

export const readMetrics = (key: string, id: string) =>
  askAbout(key, `${encodeURIComponent(id)}/metrics`, { range: "1h" }, Metrics);

export const readUsage = (key: string, id: string, since: DateTime.Utc | "created") =>
  askAbout(
    key,
    `${encodeURIComponent(id)}/usage`,
    {
      include: "deletedAt,peakCpu,peakMemoryBytes",
      ...(since !== "created" && { since: DateTime.formatIso(since) }),
    },
    Usage,
  );
