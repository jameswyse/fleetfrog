import { DateTime, Effect, Fiber, Layer, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "../client/testInstallation.ts";
import { connect, reply } from "../client/testMcpClient.ts";
import { upgradedTestDatabase } from "../persistence/migrations/testDatabaseUpgrade.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ActionsUsageReader } from "./actionsUsage.ts";
import { GithubStore } from "./githubStore.ts";
import { testGithub } from "./testGithub.ts";

const token = "github_pat_seed";
const owner = GithubOwner.make("orchard");

const linux = {
  date: "2026-12-01",
  product: "Actions",
  sku: "Actions Linux",
  quantity: 100,
  unitType: "minutes",
  pricePerUnit: 0.008,
  grossAmount: 0.8,
  discountAmount: 0.6,
  netAmount: 0.2,
  organizationName: "Orchard",
  repositoryName: "orchard/pump",
};

const settings = { connections: [{ owner, token, login: "Gardener" }], ignored: [] };

const upgrade = upgradedTestDatabase(
  "0154_actionsUsage",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into settings(id, github_json) values (1, ${JSON.stringify(settings)})`,
  ).pipe(Effect.asVoid),
);

const services = Layer.mergeAll(
  GithubStore.layer.pipe(Layer.provideMerge(upgrade)),
  testHubConfig(),
  TestClock.layer(),
);

const withReader = ActionsUsageReader.layer.pipe(Layer.provideMerge(services));
const period = { from: "2026-12-01", to: "2026-12-05" };

test(
  "an upgraded hub reads each UTC day once, including empty days, then refreshes only unsettled days",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-05T15:00:00Z"));
      const calls: string[] = [];

      const { usage, fetch } = testGithub(new Map([[token, owner]]), new Map());
      usage.set(owner, (url) => {
        assert.equal(url.pathname, "/organizations/orchard/settings/billing/usage");
        const day = url.searchParams.get("day");
        assert(day);
        calls.push(day);
        const date = "2026-12-0" + day;

        return day === "2"
          ? []
          : [
              { ...linux, date },
              {
                ...linux,
                date,
                sku: "Actions macOS",
                quantity: 10,
                pricePerUnit: 0.08,
                discountAmount: 0.8,
                netAmount: 0,
              },
              { ...linux, date, repositoryName: "shed", sku: "Actions Linux 8-core" },
              { ...linux, date, sku: "Actions Storage", unitType: "GB-hours", netAmount: 99 },
              { ...linux, date, product: "Packages", netAmount: 99 },
              { ...linux, date, product: "Copilot", netAmount: 99 },
            ];
      });

      const read = ActionsUsageReader.use((run) => run(period)).pipe(
        Effect.provide(ActionsUsageReader.layer),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );

      const report = yield* read;
      assert(report && report !== "Available" && report !== "Loading" && report !== "Unavailable");
      assert.deepEqual(calls, ["5", "4", "3", "2", "1"]);
      assert.match(report, {
        partial: false,
        minutes: 840,
        grossAmount: 9.6,
        discountAmount: 8,
        netAmount: 1.6,
        repositories: [
          {
            repository: "orchard/pump",
            minutes: 440,
            runners: [
              {
                sku: "Actions Linux",
                minutes: 400,
                grossAmount: 3.2,
                discountAmount: 2.4,
                netAmount: 0.8,
              },
              { sku: "Actions macOS", minutes: 40, netAmount: 0 },
            ],
          },
          { repository: "orchard/shed", minutes: 400, runners: [{ sku: "Actions Linux 8-core" }] },
        ],
      });
      assert.deepEqual(
        report.days.map(({ day, netAmount }) => [day, netAmount]),
        [
          ["2026-12-01", 0.4],
          ["2026-12-02", 0],
          ["2026-12-03", 0.4],
          ["2026-12-04", 0.4],
          ["2026-12-05", 0.4],
        ],
      );
      assert.deepEqual(yield* read, report);
      assert.equal(calls.length, 5);
      yield* TestClock.adjust("1 hour");
      assert.deepEqual(yield* read, report);
      assert.deepEqual(calls.slice(5), ["5", "4", "3"]);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "simultaneous readers share the request and a refused or replaced token cannot read cached names",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-05T12:00:00Z"));
      const { connection } = yield* GithubStore;
      const reader = yield* ActionsUsageReader;
      const { usage, fetch, billingRequests } = testGithub(new Map([[token, owner]]), new Map());
      usage.set(owner, [linux]);
      const read = reader(period).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const results = yield* Effect.all([read, read], { concurrency: 2 });
      assert.deepEqual(results[0], results[1]);
      assert.equal(billingRequests.length, 5);
      yield* TestClock.adjust("1 hour");
      usage.delete(owner);
      assert.equal(yield* read, null);
      assert.equal(yield* read, null);
      assert.equal(billingRequests.length, 6);
      yield* SubscriptionRef.update(
        connection,
        (saved) =>
          saved && {
            ...saved,
            connections: saved.connections.map((item) => ({ ...item, token: "github_pat_new" })),
          },
      );
      assert.equal(yield* read, null);
      assert.equal(billingRequests.length, 7);
      yield* SubscriptionRef.set(connection, null);
      assert.equal(yield* read, null);
    }).pipe(Effect.provide(withReader)),
  ),
);

test(
  "a rate limit pauses backfill without counting missing days as free",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-05T12:00:00Z"));
      const reader = yield* ActionsUsageReader;
      let requests = 0;

      const { usage, fetch } = testGithub(new Map([[token, owner]]), new Map());
      usage.set(owner, () =>
        ++requests === 2
          ? new Response(null, { status: 429, headers: { "retry-after": "120" } })
          : [linux],
      );

      const read = reader(period).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const first = yield* read;
      assert(first && first !== "Available" && first !== "Loading" && first !== "Unavailable");
      assert.equal(first.partial, true);
      assert.deepEqual(
        first.days.map(({ day }) => day),
        [period.to],
      );
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* read, first);
      assert.equal(requests, 2);
      yield* TestClock.adjust("1 minute");
      const complete = yield* read;
      assert(
        complete &&
          complete !== "Available" &&
          complete !== "Loading" &&
          complete !== "Unavailable",
      );
      assert.equal(complete.partial, false);
      assert.equal(complete.days.length, 5);
      assert.equal(requests, 6);
    }).pipe(Effect.provide(withReader)),
  ),
);

test(
  "only an admin's all-project settings client can see the Actions tool and read its report",
  liveEffect(() =>
    Effect.gen(function* () {
      const github = testGithub(new Map([[token, "gardener"]]), new Map());

      const hub = yield* installation.pipe(
        Effect.provideService(FetchHttpClient.Fetch, github.fetch),
      );

      const admin = yield* hub.signIn("admin");
      const user = yield* hub.signIn("member", "user");
      const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
      const days = { from: today, to: today };
      const grant = yield* hub.grant(admin, "read");

      const available = connect(grant.env).pipe(
        Effect.map(({ tools }) => tools.some(({ name }) => name === "usage-actions")),
      );

      const read = grant.client("ReadActionsUsage", { period: days });
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
      assert.equal(yield* available, false);
      assert.equal(
        (yield* hub.rpc(user, { _tag: "ReadActionsUsage", period: days })).outcome,
        "Denied",
      );

      const allow = (revision: number, settingsWrite: boolean) =>
        hub.rpc(admin, {
          _tag: "Update",
          revision,
          settingsWrite,
          id: grant.id,
          label: "Report",
          historyRead: false,
          projects: "all",
        });

      assert.equal((yield* allow(1, true)).outcome, "Success");
      assert.equal(yield* available, false);
      github.usage.set("gardener", [{ ...linux, date: today, repositoryName: "gardener/private" }]);
      yield* hub.dashboard
        .ConnectGithub({ owner: null, token }, { headers: { cookie: admin } })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, github.fetch));
      const { call } = yield* connect(grant.env);
      const report = reply(yield* call("usage-actions", days));
      assert.match(report, {
        netAmount: 0.2,
        repositories: [{ repository: "gardener/private", runners: [{ minutes: 100 }] }],
      });
      assert.deepEqual<unknown>(yield* read, report);
      assert.equal(github.billingRequests.length, 1);
      const backwards = yield* call("usage-actions", { from: "2026-12-06", to: "2026-12-05" });
      assert.equal(backwards.isError, true);
      assert(JSON.stringify(backwards.content).includes("start date"));
      assert.equal((yield* allow(2, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
      assert.equal((yield* call("usage-actions", days)).isError, true);
    }),
  ),
);

test(
  "a temporary GitHub outage keeps saved figures, but a refusal removes access",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-05T23:30:00Z"));
      const reader = yield* ActionsUsageReader;
      const { usage, fetch, billingRequests } = testGithub(new Map([[token, owner]]), new Map());
      usage.set(owner, [linux]);
      const read = reader(period).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const saved = yield* read;
      assert(saved && saved !== "Available" && saved !== "Loading" && saved !== "Unavailable");
      yield* TestClock.adjust("1 hour");
      usage.set(
        owner,
        Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403 }),
      );
      assert.deepEqual(yield* read, { ...saved, partial: true });
      assert.deepEqual(yield* read, { ...saved, partial: true });
      assert.equal(billingRequests.length, 6);

      const settled = yield* reader({ from: period.from, to: "2026-12-02" }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );

      assert(
        settled && settled !== "Available" && settled !== "Loading" && settled !== "Unavailable",
      );
      assert.equal(settled.partial, false);
      yield* TestClock.adjust("1 minute");
      usage.set(owner, new Response(null, { status: 503 }));
      assert.deepEqual(yield* read, { ...saved, partial: true });
      yield* TestClock.adjust("1 hour");
      usage.delete(owner);
      assert.equal(yield* read, null);
      assert.equal(yield* read, null);
    }).pipe(Effect.provide(withReader)),
  ),
);

test(
  "a historical refusal drops only the affected account and marks the report incomplete",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-05T12:00:00Z"));
      const reader = yield* ActionsUsageReader;
      const { connection } = yield* GithubStore;

      const second = {
        owner: GithubOwner.make("meadow"),
        login: "Gardener",
        token: "github_pat_meadow",
      };

      yield* SubscriptionRef.set(connection, {
        ...settings,
        connections: [...settings.connections, second],
      });

      const { usage, fetch } = testGithub(
        new Map([
          [token, owner],
          [second.token, second.owner],
        ]),
        new Map(),
      );

      usage.set(owner, (url) =>
        url.searchParams.get("day") === "5" ? [linux] : new Response(null, { status: 403 }),
      );
      usage.set(second.owner, [{ ...linux, repositoryName: "meadow/rain" }]);
      const read = reader(period).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const report = yield* read;
      assert(report && report !== "Available" && report !== "Loading" && report !== "Unavailable");
      assert.equal(report.partial, true);
      assert.deepEqual(
        report.repositories.map(({ repository }) => repository),
        ["meadow/rain"],
      );
      assert.deepEqual(yield* read, report);
    }).pipe(Effect.provide(withReader)),
  ),
);

test(
  "a browser request cannot return billing data after an admin loses access",
  liveEffect(() =>
    Effect.gen(function* () {
      const github = testGithub(new Map([[token, "gardener"]]), new Map());

      const hub = yield* installation.pipe(
        Effect.provideService(FetchHttpClient.Fetch, github.fetch),
      );

      const admin = yield* hub.signIn("admin");
      const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
      const held = Promise.withResolvers<ReadonlyArray<unknown>>();
      github.usage.set("gardener", held.promise);
      yield* hub.dashboard
        .ConnectGithub({ owner: null, token }, { headers: { cookie: admin } })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, github.fetch));

      const pending = yield* hub
        .rpc(admin, { _tag: "ReadActionsUsage", period: { from: today, to: today } })
        .pipe(Effect.forkChild);

      yield* Effect.sleep("10 millis").pipe(
        Effect.repeat({ while: () => github.billingRequests.length === 0 }),
        Effect.timeout("5 seconds"),
      );
      yield* hub.sql`update users set role='user'`;
      held.resolve([{ ...linux, date: today, repositoryName: "gardener/private" }]);
      const response = yield* Fiber.join(pending);
      assert.equal(response.outcome, "Denied");
      assert(!response.wire.includes("gardener/private"));
    }),
  ),
);

test(
  "an access check reads today's saved permission during a slow backfill",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-05T12:00:00Z"));
      const reader = yield* ActionsUsageReader;
      const { usage, fetch, billingRequests } = testGithub(new Map([[token, owner]]), new Map());
      usage.set(owner, [linux]);
      const access = reader(undefined).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      assert.equal(yield* access, "Available");
      const held = Promise.withResolvers<ReadonlyArray<unknown>>();
      usage.set(owner, held.promise);

      const pending = yield* reader(period).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.forkChild,
      );

      yield* Effect.yieldNow.pipe(Effect.repeat({ while: () => billingRequests.length < 2 }));
      assert.equal(yield* access, "Available");
      assert.equal(billingRequests.length, 2);
      held.resolve([linux]);
      yield* Fiber.join(pending);
      const sql = yield* SqlClient.SqlClient;
      const { connection } = yield* GithubStore;
      yield* SubscriptionRef.set(connection, null);

      const remaining = yield* sql`select 1 from github_actions_usage`.pipe(
        Effect.repeat({ while: (rows) => rows.length > 0 }),
      );

      assert.equal(remaining.length, 0);
    }).pipe(Effect.provide(withReader)),
  ),
);
