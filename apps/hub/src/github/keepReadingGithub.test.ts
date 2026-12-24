import { setImmediate } from "node:timers/promises";

import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { laptop, testCheckout, testFleet, testMachine } from "@fleetfrog/protocol/domain/testFleet";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { GithubReadings } from "./githubReadings.ts";
import { GithubStore, type GithubConnection } from "./githubStore.ts";
import { keepReadingGithub } from "./keepReadingGithub.ts";
import { testGithub } from "./testGithub.ts";

const token = "github_pat_seed";

const setUp = Effect.fnUntraced(function* (paths: ReadonlyArray<string>) {
  const github = testGithub(token, new Map(paths.map((path) => [path, { open: [] }])));

  const connection = yield* SubscriptionRef.make<GithubConnection | null>({
    token,
    login: "gardener",
  });

  const fleet = buildFleet(
    testFleet([
      testMachine(laptop),
      paths.map((path) =>
        testCheckout(`/work/${path}`, { _tag: "Remote", host: "github.com", path }),
      ),
    ]),
  );

  const context = yield* Layer.build(
    Layer.mergeAll(
      GithubReadings.layer,
      DashboardPresence.layer,
      Layer.mock(GithubStore, { connection }),
      Layer.mock(FleetFeed, { current: () => Effect.succeed(fleet) }),
      Layer.mock(PollingStore, {
        settings: yield* SubscriptionRef.make(defaultPollingSettings),
      }),
    ),
  );

  return yield* Effect.gen(function* () {
    const readings = yield* GithubReadings;
    const presence = yield* DashboardPresence;

    yield* keepReadingGithub.pipe(
      Effect.provideService(FetchHttpClient.Fetch, github.fetch),
      Effect.forkScoped,
    );

    const settled = (requests: number) =>
      SubscriptionRef.changes(readings).pipe(
        Stream.filter(
          ({ checkedAt, failure }) =>
            github.requests.length >= requests && (checkedAt !== null || failure !== null),
        ),
        Stream.runHead,
        Effect.andThen(SubscriptionRef.get(readings)),
      );

    const numbers = (path: string) =>
      SubscriptionRef.get(readings).pipe(
        Effect.map(({ pullRequests }) =>
          pullRequests
            .get(RepositoryKey.make(`remote:github.com/${path}`))
            ?.pullRequests.map(({ number }) => number),
        ),
      );

    return {
      ...github,
      connection,
      readings,
      settled,
      numbers,
      open: presence.watch.pipe(
        Effect.flatMap((beats) => Effect.forkScoped(Stream.runDrain(Stream.fromQueue(beats)))),
      ),
    };
  }).pipe(Effect.provideContext(context));
});

test(
  "GitHub hears nothing until a dashboard opens, then once an interval",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, settled } = yield* setUp(["orchard/pump"]);
      yield* TestClock.adjust("1 day");
      assert.equal(requests.length, 0);

      yield* open;
      yield* settled(1);
      yield* TestClock.adjust("14 minutes");
      assert.equal(requests.length, 1);

      yield* TestClock.adjust("1 minute");
      yield* settled(2);
      assert.equal(requests.length, 2);
    }),
  ),
);

test(
  "45 repositories take three requests, all to GitHub's API",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 45 }, (_, index) => `orchard/tree-${index}`);
      const { open, requests, settled } = yield* setUp(paths);
      yield* open;
      yield* settled(3);

      assert.deepEqual(
        requests.map(({ asked }) => asked.length),
        [20, 20, 5],
      );
      assert(requests.every(({ url }) => url === "https://api.github.com/graphql"));
    }),
  ),
);

test(
  "a repository the token can't read keeps its last answer while the others update",
  testEffect(() =>
    Effect.gen(function* () {
      const { numbers, open, repositories, settled } = yield* setUp([
        "orchard/gate",
        "orchard/pump",
      ]);

      repositories.set("orchard/gate", { open: [{ number: 1, branch: "hinge" }] });
      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      yield* open;
      const first = yield* settled(1);

      repositories.delete("orchard/gate");
      repositories.set("orchard/pump", { open: [{ number: 3, branch: "seal" }] });
      yield* TestClock.adjust("15 minutes");

      const next = yield* settled(2);
      assert.deepEqual([...next.unreadable], ["orchard/gate"]);
      assert.deepEqual(yield* numbers("orchard/gate"), [1]);
      assert.deepEqual(yield* numbers("orchard/pump"), [3]);

      const gate = RepositoryKey.make("remote:github.com/orchard/gate");
      assert.deepEqual(next.pullRequests.get(gate), first.pullRequests.get(gate));
    }),
  ),
);

test(
  "an outage and then an expired token keep the last answers and when they were read",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, repositories, settled } = yield* setUp(["orchard/pump"]);
      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      yield* open;
      const { pullRequests, checkedAt } = yield* settled(1);

      answerReadsWith(() => new Response("Bad gateway", { status: 502 }));
      yield* TestClock.adjust("15 minutes");
      const outage = yield* settled(2);
      assert.equal(outage.failure?.reason, "Unavailable");

      answerReadsWith(() => Response.json({ message: "Bad credentials" }, { status: 401 }));
      yield* TestClock.adjust("15 minutes");
      const expired = yield* settled(3);
      assert.equal(expired.failure?.reason, "TokenRejected");
      assert.deepEqual(expired.pullRequests, pullRequests);
      assert.deepEqual(expired.checkedAt, checkedAt);
    }),
  ),
);

test(
  "the hub waits as long as GitHub asks",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, requests, settled } = yield* setUp(["orchard/pump"]);
      answerReadsWith(() =>
        Response.json(
          { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
          { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "3600" } },
        ),
      );
      yield* open;
      const { failure } = yield* settled(1);
      assert.equal(failure?.reason, "RateLimited");

      yield* TestClock.adjust("59 minutes");
      assert.equal(requests.length, 1);
      yield* TestClock.adjust("1 minute");
      yield* settled(2);
    }),
  ),
);

test(
  "a refusal without a time stops the pass for a minute, and an outage only skips its own batch",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 45 }, (_, index) => `orchard/tree-${index}`);
      const { answerReadsWith, open, readings, requests, settled } = yield* setUp(paths);
      answerReadsWith(() => Response.json({ errors: [{ message: "Secondary rate limit" }] }));
      yield* open;
      assert.equal((yield* settled(1)).failure?.reason, "RateLimited");
      assert.equal(requests.length, 1);

      answerReadsWith((asked) =>
        asked.includes("orchard/tree-0") ? new Response("", { status: 502 }) : null,
      );
      yield* TestClock.adjust("15 minutes");
      yield* settled(4);

      const { checkedAt, failure, pullRequests } = yield* SubscriptionRef.get(readings);
      assert.equal(failure?.reason, "Unavailable");
      assert.equal(pullRequests.size, 25);
      assert(checkedAt !== null);
    }),
  ),
);

test(
  "other people's pull requests on public repositories are left out, and a fork's branch never looks like a local one",
  testEffect(() =>
    Effect.gen(function* () {
      const { numbers, open, repositories, settled } = yield* setUp([
        "orchard/pump",
        "strangers/plough",
        "strangers/shared",
      ]);

      repositories.set("orchard/pump", {
        private: false,
        open: [{ number: 2, branch: "main", fork: "stranger" }],
      });
      repositories.set("strangers/plough", {
        private: false,
        permission: "READ",
        open: [
          { number: 9, branch: "share" },
          { number: 8, branch: "handle", fork: "gardener", mine: true },
        ],
      });
      repositories.set("strangers/shared", {
        permission: "READ",
        open: [{ number: 4, branch: "furrow" }],
      });
      yield* open;

      const { pullRequests } = yield* settled(1);
      assert.deepEqual(yield* numbers("strangers/plough"), [8]);
      assert.deepEqual(yield* numbers("strangers/shared"), [4]);

      const pump = pullRequests.get(RepositoryKey.make("remote:github.com/orchard/pump"));
      assert.deepEqual(
        pump?.pullRequests.map(({ branch }) => branch),
        ["stranger:main"],
      );
    }),
  ),
);

test(
  "disconnecting while GitHub is answering leaves nothing behind",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, connection, open, readings, repositories, requests } = yield* setUp([
        "orchard/pump",
      ]);

      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      const held = Promise.withResolvers<null>();
      const asked = Promise.withResolvers<void>();
      answerReadsWith(() => {
        asked.resolve();

        return held.promise;
      });
      yield* open;
      yield* Effect.promise(() => asked.promise);

      const shown = yield* SubscriptionRef.changes(readings).pipe(
        Stream.map(({ pullRequests }) => pullRequests.size),
        Stream.takeUntil((size) => size > 0),
        Stream.runCollect,
        Effect.forkScoped,
      );

      yield* SubscriptionRef.set(connection, null);
      held.resolve(null);
      yield* Effect.promise(() => setImmediate());
      yield* TestClock.adjust("1 day");

      assert.equal(shown.pollUnsafe(), undefined);
      assert.equal(requests.length, 1);
    }),
  ),
);
