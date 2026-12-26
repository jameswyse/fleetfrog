import { DateTime, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { actionsCost, GithubBilling, keepReadingGithubBilling } from "./githubBilling.ts";
import { GithubStore, type GithubSettings } from "./githubStore.ts";
import { testGithub } from "./testGithub.ts";

const settings: GithubSettings = {
  connections: ["gardener", "orchard", "meadow"].map((owner) => ({
    owner: GithubOwner.make(owner),
    login: "Gardener",
    token: `github_pat_${owner}`,
  })),
  ignored: [],
};

const setUp = Effect.gen(function* () {
  const connection = yield* SubscriptionRef.make<GithubSettings | null>(settings);
  const readings = yield* GithubBilling;
  const { watchers } = yield* DashboardPresence;

  const { billingRequests, usage, fetch } = testGithub(
    new Map(settings.connections.map(({ owner, token }) => [token, owner])),
    new Map(),
  );

  yield* keepReadingGithubBilling.pipe(
    Effect.provide(Layer.mock(GithubStore, { connection })),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.forkScoped,
  );

  const cost = SubscriptionRef.get(readings).pipe(
    Effect.flatMap((latest) => actionsCost(settings, latest)),
  );

  return { billingRequests, usage, readings, cost, watchers, connection };
});

test(
  "only visible dashboards poll monthly Actions costs, including storage, once an hour per owner",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T22:30:00Z"));
      const { billingRequests: urls, usage, readings, watchers } = yield* setUp;

      usage.set("gardener", [
        {
          product: "Actions",
          sku: "Actions Linux",
          netAmount: 2,
          grossAmount: 7,
          repositoryName: "pump",
        },
        { product: "actions", sku: "Actions Storage", netAmount: 0.25 },
        { product: "Packages", netAmount: 4 },
      ]);
      usage.set("orchard", [{ product: "Actions" }]);
      yield* TestClock.adjust("1 minute");
      assert.equal(urls.length, 0);

      const settled = (count: number) =>
        SubscriptionRef.changes(readings).pipe(
          Stream.filter(({ owners }) => urls.length >= count && owners.length > 0),
          Stream.runHead,
          Effect.andThen(SubscriptionRef.get(readings)),
        );

      yield* SubscriptionRef.set(watchers, 1);
      const first = yield* settled(3);
      assert.deepEqual(urls, [
        "https://api.github.com/users/gardener/settings/billing/usage?year=2026&month=12",
        "https://api.github.com/organizations/orchard/settings/billing/usage?year=2026&month=12",
        "https://api.github.com/organizations/meadow/settings/billing/usage?year=2026&month=12",
      ]);
      assert.deepEqual(yield* actionsCost(settings, first), {
        since: DateTime.makeUnsafe("2026-12-01"),
        dollars: 2.25,
        partial: true,
      });
      assert.equal(yield* actionsCost(null, first), undefined);
      assert.equal(
        yield* actionsCost(
          {
            ...settings,
            connections: settings.connections.map((item) => ({ ...item, token: "github_pat_new" })),
          },
          first,
        ),
        undefined,
      );
      assert.equal(
        yield* actionsCost(
          {
            ...settings,
            connections: settings.connections.map((item) => ({ ...item, login: "new-gardener" })),
          },
          first,
        ),
        undefined,
      );
      usage.set("meadow", new Response(null, { status: 503 }));
      usage.set("orchard", [{ product: "Actions", netAmount: 1 }]);
      yield* TestClock.adjust("1 minute");
      assert.match(yield* actionsCost(settings, yield* settled(4)), {
        dollars: 3.25,
        partial: false,
      });
      yield* TestClock.adjust("58 minutes");
      assert.equal(urls.length, 4);
      yield* TestClock.adjust("1 minute");
      assert.match(yield* actionsCost(settings, yield* settled(6)), {
        dollars: 3.25,
        partial: false,
      });
      usage.delete("meadow");
      yield* TestClock.adjust("1 minute");
      assert.match(yield* actionsCost(settings, yield* settled(8)), {
        dollars: 3.25,
        partial: false,
      });
      usage.set("meadow", new Response(null, { status: 404, headers: { "retry-after": "120" } }));
      yield* TestClock.adjust("28 minutes");
      const january = yield* settled(11);
      assert.equal(yield* actionsCost(settings, first), undefined);
      assert.match(yield* actionsCost(settings, january), { partial: true });
      assert.equal(DateTime.formatIso(january.since), "2027-01-01T00:00:00.000Z");
      yield* SubscriptionRef.set(watchers, 0);
      yield* TestClock.adjust("2 hours");
      assert.equal(urls.length, 11);
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);

test(
  "a report finishing in a new month refreshes straight away",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T23:59:58Z"));
      const { billingRequests, usage, watchers } = yield* setUp;

      const held = Promise.withResolvers<ReadonlyArray<unknown>>();

      usage.set("gardener", held.promise);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("3 seconds");
      assert.equal(billingRequests.length, 2);
      assert.contains(billingRequests.at(-1) ?? "", "year=2027&month=1");
      held.resolve([]);
      yield* TestClock.adjust("1 minute");
      assert.contains(billingRequests.at(-1) ?? "", "year=2027&month=1");
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);

test(
  "a failed report keeps this month's cost and retries without polling the other owners again",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T22:55:00Z"));
      const { billingRequests, usage, cost, watchers } = yield* setUp;

      usage.set("gardener", [{ product: "Actions", netAmount: 1 }]);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.match(yield* cost, { dollars: 1, partial: false });
      usage.set("gardener", new Response(null, { status: 500 }));
      yield* TestClock.adjust("1 hour");
      assert.equal(billingRequests.length, 6);
      assert.match(yield* cost, { dollars: 1, partial: false });

      usage.set("gardener", new Response(null, { status: 429, headers: { "retry-after": "120" } }));
      yield* TestClock.adjust("1 minute");
      assert.equal(billingRequests.length, 7);
      usage.set("gardener", [{ product: "Actions", netAmount: 2 }]);
      yield* TestClock.adjust("1 minute");
      assert.equal(billingRequests.length, 7);
      yield* TestClock.adjust("1 minute");
      assert.equal(billingRequests.length, 8);
      assert.match(yield* cost, { dollars: 2, partial: false });

      usage.set("gardener", new Response(null, { status: 503 }));
      usage.set("orchard", [{ product: "Actions", netAmount: 3 }]);
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(yield* cost, {
        since: DateTime.makeUnsafe("2027-01-01"),
        dollars: 3,
        partial: true,
      });
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);

test(
  "an ambiguous denial after a good report keeps the figure marked partial and backs off if repeated",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-15T12:00:00Z"));
      const { billingRequests, usage, cost, watchers } = yield* setUp;

      usage.set("gardener", [{ product: "Actions", netAmount: 1 }]);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.match(yield* cost, { dollars: 1, partial: false });
      usage.delete("gardener");
      yield* TestClock.adjust("1 hour");
      assert.match(yield* cost, { dollars: 1, partial: true });
      usage.set("gardener", new Response(null, { status: 404 }));
      yield* TestClock.adjust("1 minute");
      assert.equal(billingRequests.length, 7);
      assert.match(yield* cost, { dollars: 1, partial: true });
      usage.set("gardener", [{ product: "Actions", netAmount: 2 }]);
      yield* TestClock.adjust("2 minutes");
      assert.equal(billingRequests.length, 7);
      yield* TestClock.adjust("58 minutes");
      assert.match(yield* cost, { dollars: 2, partial: false });
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);

test(
  "disconnecting a slow owner preserves other owners' completed reports and retry deadlines",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T22:55:00Z"));
      const { billingRequests, usage, connection, readings } = yield* setUp;
      const { watchers } = yield* DashboardPresence;
      usage.set("gardener", [{ product: "Actions", netAmount: 1 }]);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      const held = Promise.withResolvers<ReadonlyArray<unknown>>();
      usage.set("gardener", new Response(null, { status: 429, headers: { "retry-after": "600" } }));
      usage.set("orchard", held.promise);
      yield* TestClock.adjust("1 hour");
      assert.equal(billingRequests.length, 5);

      const remaining = {
        ...settings,
        connections: settings.connections.filter(({ owner }) => owner !== "orchard"),
      };

      yield* SubscriptionRef.set(connection, remaining);
      yield* TestClock.adjust("1 second");
      assert.equal(billingRequests.length, 6);
      assert.match(yield* actionsCost(remaining, yield* SubscriptionRef.get(readings)), {
        dollars: 1,
      });
      held.resolve([]);
      usage.set("gardener", [{ product: "Actions", netAmount: 2 }]);
      const january = Promise.withResolvers<ReadonlyArray<unknown>>();
      usage.set("meadow", january.promise);
      yield* TestClock.adjust("5 minutes");
      assert.equal(billingRequests.length, 7);
      assert.equal(yield* actionsCost(remaining, yield* SubscriptionRef.get(readings)), undefined);
      yield* SubscriptionRef.set(connection, {
        ...settings,
        connections: settings.connections.slice(0, 1),
      });
      yield* TestClock.adjust("1 second");
      assert.equal(billingRequests.length, 7);
      january.resolve([]);
      yield* TestClock.adjust("5 minutes");
      assert.equal(billingRequests.length, 8);
      assert.match(yield* actionsCost(remaining, yield* SubscriptionRef.get(readings)), {
        dollars: 2,
      });
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);

test(
  "a new month clears the amount without shortening the retry after a possible secondary limit",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T22:59:55Z"));
      const { billingRequests, usage, cost, watchers } = yield* setUp;
      usage.set("gardener", [{ product: "Actions", netAmount: 1 }]);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      usage.delete("gardener");
      yield* TestClock.adjust("1 hour");
      assert.match(yield* cost, { dollars: 1, partial: true });
      usage.set("gardener", [{ product: "Actions", netAmount: 2 }]);
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* cost, undefined);
      assert.equal(billingRequests.length, 8);
      yield* TestClock.adjust("55 seconds");
      assert.match(yield* cost, { dollars: 2, partial: false });
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);
