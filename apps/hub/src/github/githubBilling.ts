import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Result,
  Schema,
  SubscriptionRef,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { sameSecret } from "../auth/sameSecret.ts";
import { callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { rateLimited, unavailable } from "../connections/connectionFailure.ts";
import { followConnection, retryDelay } from "../connections/followConnection.ts";
import { deniedAccess, waitAskedFor } from "./githubApi.ts";
import { GithubStore } from "./githubStore.ts";

import type { GithubConnection, GithubSettings } from "./githubStore.ts";

const Usage = Schema.Struct({
  usageItems: Schema.Array(Schema.Struct({ product: Schema.String, netAmount: Schema.Finite })),
});

export const readBilling = Effect.fn("GithubBilling.read")(function* (
  { owner, login, token }: GithubConnection,
  since: DateTime.Utc,
  interval: "day" | "month",
) {
  const account = owner.toLowerCase() === login.toLowerCase() ? "users" : "organizations";
  const { year, month, day } = DateTime.toPartsUtc(since);
  const url = `https://api.github.com/${account}/${encodeURIComponent(owner)}/settings/billing/usage`;

  const response = yield* callService(
    "GitHub",
    token,
    HttpClientRequest.get(url, {
      urlParams: interval === "day" ? { year, month, day } : { year, month },
    }),
  ).pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));

  if (
    (yield* deniedAccess(response)) ||
    (response.status === 404 &&
      response.headers["x-ratelimit-remaining"] !== "0" &&
      !response.headers["retry-after"])
  ) {
    return "Denied" as const;
  }

  if (response.status === 401) {
    return undefined;
  }

  if (response.status !== 200) {
    const wait = yield* waitAskedFor(response);

    return yield* wait === null
      ? unavailable("GitHub couldn't answer the billing request.")
      : rateLimited("GitHub", wait);
  }

  return response;
});

const readCost = Effect.fn("GithubBilling.readCost")(
  function* (connection: GithubConnection, since: DateTime.Utc) {
    const response = yield* readBilling(connection, since, "month");

    if (response === "Denied" || response === undefined) {
      return response;
    }

    const { usageItems } = yield* HttpClientResponse.schemaBodyJson(Usage)(response).pipe(
      Effect.mapError(() => unavailable("GitHub returned an unreadable billing report.")),
    );

    return usageItems.reduce(
      (total, { product, netAmount }) =>
        product.toLowerCase() === "actions" ? total + netAmount : total,
      0,
    );
  },
  giveUpAfter20Seconds("GitHub"),
  Effect.result,
);

interface OwnerBill {
  readonly connection: GithubConnection;
  readonly dollars: number | null | undefined;
  readonly refused: boolean;
  readonly nextRead: DateTime.Utc;
}

interface Billing {
  readonly since: DateTime.Utc;
  readonly owners: ReadonlyArray<OwnerBill>;
  readonly failure: null;
}

const empty: Billing = { since: DateTime.makeUnsafe(0), owners: [], failure: null };

export class GithubBilling extends Context.Service<
  GithubBilling,
  SubscriptionRef.SubscriptionRef<Billing>
>()("fleetfrog/GithubBilling") {
  static readonly layer = Layer.effect(this)(SubscriptionRef.make(empty));
}

function current(settings: GithubSettings | null, billing: Billing): Billing {
  return {
    ...billing,
    owners: billing.owners.filter(({ connection }) =>
      settings?.connections.some(
        ({ owner, token, login }) =>
          owner === connection.owner &&
          login === connection.login &&
          sameSecret(token, connection.token),
      ),
    ),
  };
}

export const actionsCost = Effect.fnUntraced(function* (
  settings: GithubSettings | null,
  billing: Billing,
) {
  if (!DateTime.Equivalence(billing.since, DateTime.startOf(yield* DateTime.now, "month"))) {
    return undefined;
  }

  const { owners, since } = current(settings, billing);

  const answered = owners.flatMap(({ dollars }) =>
    dollars === null || dollars === undefined ? [] : [dollars],
  );

  return answered.length === 0
    ? undefined
    : {
        since,
        dollars: answered.reduce((sum, amount) => sum + amount, 0),
        partial: owners.some(({ dollars, refused }) => dollars === null || refused),
      };
});

const refresh = Effect.fnUntraced(function* (
  connection: GithubConnection,
  previous: OwnerBill | undefined,
  since: DateTime.Utc,
) {
  const result = yield* readCost(connection, since);
  const now = yield* DateTime.now;
  const nextMonth = DateTime.add(since, { months: 1 });
  const hourly = DateTime.min(nextMonth, DateTime.add(now, { hours: 1 }));

  if (Result.isFailure(result)) {
    return {
      connection,
      dollars: previous ? previous.dollars : null,
      refused: previous?.refused ?? false,
      nextRead: DateTime.addDuration(now, retryDelay(result.failure)),
    };
  }

  if (result.success === "Denied") {
    if (previous?.dollars === undefined || previous.dollars === null) {
      return { connection, dollars: undefined, refused: false, nextRead: hourly };
    }

    const earliest = DateTime.add(now, { minutes: 1 });

    return {
      ...previous,
      refused: true,
      nextRead: previous.refused ? DateTime.max(earliest, hourly) : earliest,
    };
  }

  return { connection, dollars: result.success, refused: false, nextRead: hourly };
});

export const keepReadingGithubBilling = Effect.gen(function* () {
  const store = yield* GithubStore;
  const readings = yield* GithubBilling;

  const interval = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const { since, owners } = yield* SubscriptionRef.get(readings);

    const next = owners.reduce(
      (earliest, owner) => DateTime.min(earliest, owner.nextRead),
      DateTime.add(since, { months: 1 }),
    );

    return Duration.min(
      Duration.hours(1),
      Duration.millis(Math.max(0, next.epochMilliseconds - now.epochMilliseconds)),
    );
  });

  return yield* followConnection({
    connection: store.connection,
    readings,
    readingsFrom: current,
    read: Effect.fnUntraced(function* ({ connections }: GithubSettings) {
      const now = yield* DateTime.now;
      const since = DateTime.startOf(now, "month");
      const nextMonth = DateTime.add(since, { months: 1 });
      const previous = yield* SubscriptionRef.get(readings);
      const owners = new Map(previous.owners.map((bill) => [bill.connection.owner, bill]));

      const publish = () =>
        SubscriptionRef.set(readings, { since, owners: [...owners.values()], failure: null });

      if (!DateTime.Equivalence(previous.since, since)) {
        for (const [owner, bill] of owners) {
          owners.set(owner, { ...bill, dollars: null, refused: false });
        }

        yield* publish();
      }

      yield* Effect.gen(function* () {
        for (const connection of connections) {
          const last = owners.get(connection.owner);

          if (!last || DateTime.isLessThanOrEqualTo(last.nextRead, now)) {
            owners.set(connection.owner, yield* refresh(connection, last, since));
          }
        }
      }).pipe(Effect.timeoutOption(DateTime.distance(now, nextMonth)), Effect.onExit(publish));
    }),
    interval,
    freshFor: interval,
    task: "Reading GitHub Actions costs",
  });
});
