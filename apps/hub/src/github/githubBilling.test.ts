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

test(
  "only visible dashboards poll monthly Actions costs, including storage, once an hour per owner",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T21:30:00Z"));
      const connection = yield* SubscriptionRef.make<GithubSettings | null>(settings);
      const readings = yield* GithubBilling;
      const { watchers } = yield* DashboardPresence;

      const {
        billingRequests: urls,
        usage,
        fetch,
      } = testGithub(
        new Map(settings.connections.map(({ owner, token }) => [token, owner])),
        new Map(),
      );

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
      yield* keepReadingGithubBilling.pipe(
        Effect.provide(Layer.mock(GithubStore, { connection })),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.forkScoped,
      );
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
      assert.deepEqual(actionsCost(settings, first), {
        since: DateTime.makeUnsafe("2026-12-01"),
        dollars: 2.25,
        partial: true,
      });
      assert.equal(actionsCost(null, first), undefined);
      assert.equal(
        actionsCost(
          {
            ...settings,
            connections: settings.connections.map((item) => ({ ...item, token: "github_pat_new" })),
          },
          first,
        ),
        undefined,
      );
      usage.set("meadow", new Response(null, { status: 503 }));
      usage.set("orchard", [{ product: "Actions", netAmount: 1 }]);
      yield* TestClock.adjust("59 minutes");
      assert.equal(urls.length, 3);
      yield* TestClock.adjust("1 minute");
      assert.match(actionsCost(settings, yield* settled(6)), { dollars: 3.25, partial: true });
      usage.delete("meadow");
      yield* TestClock.adjust("1 hour");
      assert.match(actionsCost(settings, yield* settled(9)), { dollars: 3.25, partial: false });
      usage.set("meadow", new Response(null, { status: 404, headers: { "retry-after": "120" } }));
      yield* TestClock.adjust("29 minutes");
      const january = yield* settled(12);
      assert.match(actionsCost(settings, january), { partial: true });
      assert.equal(DateTime.formatIso(january.since), "2027-01-01T00:00:00.000Z");
      yield* SubscriptionRef.set(watchers, 0);
      yield* TestClock.adjust("2 hours");
      assert.equal(urls.length, 12);
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);

test(
  "a report finishing in a new month refreshes straight away",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T23:59:58Z"));
      const connection = yield* SubscriptionRef.make<GithubSettings | null>(settings);
      const { watchers } = yield* DashboardPresence;

      const { billingRequests, usage, fetch } = testGithub(
        new Map(settings.connections.map(({ owner, token }) => [token, owner])),
        new Map(),
      );

      const held = Promise.withResolvers<ReadonlyArray<unknown>>();

      usage.set("gardener", held.promise);
      yield* SubscriptionRef.set(watchers, 1);
      yield* keepReadingGithubBilling.pipe(
        Effect.provide(Layer.mock(GithubStore, { connection })),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("3 seconds");
      assert.equal(billingRequests.length, 1);
      held.resolve([]);
      yield* TestClock.adjust("1 minute");
      assert.contains(billingRequests.at(-1) ?? "", "year=2027&month=1");
    }).pipe(Effect.provide([GithubBilling.layer, DashboardPresence.layer])),
  ),
);
