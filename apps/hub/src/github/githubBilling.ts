import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  SubscriptionRef,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { sameSecret } from "../auth/sameSecret.ts";
import { callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { followConnection } from "../connections/followConnection.ts";
import { GithubStore } from "./githubStore.ts";

import type { GithubConnection, GithubSettings } from "./githubStore.ts";

const Usage = Schema.Struct({
  usageItems: Schema.Array(Schema.Struct({ product: Schema.String, netAmount: Schema.Finite })),
});

const readCost = Effect.fn("GithubBilling.readCost")(
  function* ({ owner, login, token }: GithubConnection, since: DateTime.Utc) {
    const account = owner.toLowerCase() === login.toLowerCase() ? "users" : "organizations";
    const { year, month } = DateTime.toPartsUtc(since);
    const url = `https://api.github.com/${account}/${encodeURIComponent(owner)}/settings/billing/usage`;

    const response = yield* callService(
      "GitHub",
      token,
      HttpClientRequest.get(url, { urlParams: { year, month } }),
    ).pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));

    if (
      response.status === 401 ||
      ((response.status === 403 || response.status === 404) &&
        response.headers["x-ratelimit-remaining"] !== "0" &&
        !response.headers["retry-after"])
    ) {
      return undefined;
    }

    if (response.status !== 200) {
      return null;
    }

    const { usageItems } = yield* HttpClientResponse.schemaBodyJson(Usage)(response);

    return usageItems.reduce(
      (total, { product, netAmount }) =>
        product.toLowerCase() === "actions" ? total + netAmount : total,
      0,
    );
  },
  giveUpAfter20Seconds("GitHub"),
  Effect.option,
);

interface Billing {
  readonly since: DateTime.Utc;
  readonly owners: ReadonlyArray<{
    readonly connection: GithubConnection;
    readonly dollars: number | null;
  }>;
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
        ({ owner, token }) => owner === connection.owner && sameSecret(token, connection.token),
      ),
    ),
  };
}

export function actionsCost(settings: GithubSettings | null, billing: Billing) {
  const { owners, since } = current(settings, billing);
  const answered = owners.flatMap(({ dollars }) => (dollars === null ? [] : [dollars]));

  return answered.length === 0
    ? undefined
    : {
        since,
        dollars: answered.reduce((sum, amount) => sum + amount, 0),
        partial: answered.length < owners.length,
      };
}

export const keepReadingGithubBilling = Effect.gen(function* () {
  const store = yield* GithubStore;
  const readings = yield* GithubBilling;

  const interval = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const { since } = yield* SubscriptionRef.get(readings);
    const next = DateTime.add(since, { months: 1 });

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
      const since = DateTime.startOf(yield* DateTime.now, "month");
      const owners = [];

      for (const account of connections) {
        const dollars = Option.getOrNull(yield* readCost(account, since));

        if (dollars !== undefined) {
          owners.push({ connection: account, dollars });
        }
      }

      yield* SubscriptionRef.set(readings, { since, owners, failure: null });
    }),
    interval,
    freshFor: interval,
    task: "Reading GitHub Actions costs",
  });
});
