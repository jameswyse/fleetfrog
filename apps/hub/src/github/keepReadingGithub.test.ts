import { setImmediate } from "node:timers/promises";

import { DateTime, Deferred, Effect, Fiber, Layer, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { laptop, testCheckout, testFleet, testMachine } from "@fleetfrog/protocol/domain/testFleet";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { fleetReading, GithubReadings, readAndRefreshGithub } from "./githubReadings.ts";
import { githubStatus } from "./githubStatus.ts";
import { changeIgnoredOwners, GithubStore } from "./githubStore.ts";
import { keepReadingGithub } from "./keepReadingGithub.ts";
import { pullRequestPage } from "./pullRequestPage.ts";
import { testGithub } from "./testGithub.ts";

import type { GithubConnection, GithubSettings } from "./githubStore.ts";

const connected = (owner: string, token = `github_pat_${owner}`): GithubConnection => ({
  owner: GithubOwner.make(owner),
  token,
  login: "gardener",
});

const user = UserId.make("45c6a138-eee9-4322-a4bd-b2ca28531175");

const keyOf = (path: string) => RepositoryKey.make(`remote:github.com/${path}`);

const setUp = Effect.fnUntraced(function* (
  paths: ReadonlyArray<string>,
  connections: ReadonlyArray<GithubConnection> = [connected("orchard")],
) {
  const github = testGithub(
    new Map(["orchard", "gardener", "meadow"].map((owner) => [`github_pat_${owner}`, owner])),
    new Map(paths.map((path) => [path, { open: [] }])),
  );

  const connection = yield* SubscriptionRef.make<GithubSettings | null>({
    connections,
    ignored: [],
  });

  const fleet = buildFleet(
    testFleet([
      testMachine(laptop),
      paths.map((path) =>
        testCheckout(`/work/${path}`, { _tag: "Remote", host: "github.com", path }),
      ),
    ]),
  );

  const polling = yield* SubscriptionRef.make(defaultPollingSettings);

  const context = yield* Layer.build(
    Layer.mergeAll(
      GithubReadings.layer,
      DashboardPresence.layer,
      Layer.mock(GithubStore, {
        connection,
        save: (change, recordChange) =>
          SubscriptionRef.updateEffect(connection, (previous) =>
            Effect.as(recordChange(previous), change(previous)),
          ).pipe(Effect.uninterruptible),
      }),
      Layer.mock(FleetFeed, { current: () => Effect.succeed(fleet) }),
      Layer.mock(PollingStore, { settings: polling }),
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
        Stream.filter(({ next }) => github.requests.length >= requests && next !== undefined),
        Stream.runHead,
        Effect.andThen(SubscriptionRef.get(readings)),
      );

    const expiryRead = (token: string) =>
      SubscriptionRef.changes(readings).pipe(
        Stream.filter(({ tokenExpiries }) =>
          tokenExpiries.some((expiry) => expiry.token === token),
        ),
        Stream.runHead,
      );

    const reading = (path: string) =>
      SubscriptionRef.get(readings).pipe(
        Effect.map(({ repositories }) => repositories.get(keyOf(path))?.pullRequests),
      );

    const numbers = (path: string) =>
      reading(path).pipe(Effect.map((read) => read?.pullRequests.map(({ number }) => number)));

    const status = Effect.gen(function* () {
      const saved = yield* SubscriptionRef.get(connection);
      assert(saved !== null);

      return githubStatus(saved, yield* SubscriptionRef.get(readings));
    });

    const page = Effect.gen(function* () {
      return pullRequestPage(
        fleet,
        { filter: "all", query: "", page: 0, machine: null, repositories: null },
        null,
        yield* SubscriptionRef.get(connection),
        yield* SubscriptionRef.get(readings),
        yield* DateTime.now,
        { demo: false, watched: (yield* SubscriptionRef.get(presence.watchers)) > 0 },
      );
    });

    return {
      ...github,
      mobile: readAndRefreshGithub.pipe(Effect.provideContext(context)),
      page,
      fleet,
      connection,
      polling,
      readings,
      settled,
      expiryRead,
      reading,
      numbers,
      status,
      owners: Effect.map(status, (current) => current.owners),
      open: Effect.forkScoped(Stream.runDrain(presence.watch)),
    };
  }).pipe(Effect.provideContext(context));
});

test(
  "GitHub is read hourly, and every two minutes while a dashboard is open",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, settled } = yield* setUp(["orchard/pump"]);
      yield* settled(1);
      yield* TestClock.adjust("59 minutes");
      assert.equal(requests.length, 1);

      const dashboard = yield* open;
      yield* settled(2);
      yield* TestClock.adjust("119 seconds");
      assert.equal(requests.length, 2);

      yield* TestClock.adjust("1 second");
      yield* settled(3);

      yield* Fiber.interrupt(dashboard);
      yield* TestClock.adjust("59 minutes");
      assert.equal(requests.length, 3);
      yield* TestClock.adjust("1 minute");
      yield* settled(4);
    }),
  ),
);

test(
  "mobile reads wake GitHub without a dashboard, share the interval and return to idle",
  testEffect(() =>
    Effect.gen(function* () {
      const { mobile, repositories, requests, settled } = yield* setUp(["orchard/pump"]);
      yield* settled(1);
      yield* TestClock.adjust("31 minutes");
      repositories.set("orchard/pump", { open: [{ number: 3, branch: "seal" }] });
      yield* mobile;
      yield* settled(2);

      const updated = yield* mobile;
      assert.equal(fleetReading(updated, keyOf("orchard/pump"))?.pullRequests[0]?.number, 3);
      yield* mobile;
      yield* TestClock.adjust("119 seconds");
      assert.equal(requests.length, 2);
      yield* TestClock.adjust("1 second");
      yield* settled(3);
      yield* TestClock.adjust("59 minutes");
      assert.equal(requests.length, 3);
      yield* TestClock.adjust("1 minute");
      yield* settled(4);
    }),
  ),
);

test(
  "GitHub is read at most once a minute, however short the saved interval",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, polling, requests, settled } = yield* setUp(["orchard/pump"]);
      yield* SubscriptionRef.set(polling, { ...defaultPollingSettings, githubSeconds: 5 });
      yield* open;
      yield* settled(1);

      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, 1);

      yield* TestClock.adjust("1 second");
      yield* settled(2);
      assert.equal(requests.length, 2);
    }),
  ),
);

test(
  "another dashboard cannot accelerate the two minute polling interval",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, settled } = yield* setUp(["orchard/pump"]);
      const first = yield* open;
      yield* settled(1);
      yield* Fiber.interrupt(first);

      yield* TestClock.adjust("50 seconds");
      const early = yield* open;
      yield* TestClock.adjust("20 seconds");
      assert.equal(requests.length, 1);

      yield* Fiber.interrupt(early);
      yield* TestClock.adjust("1 minute");
      assert.equal(requests.length, 1);
      yield* open;
      yield* settled(2);

      yield* TestClock.adjust("1 minute");
      yield* open;
      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, 2);
      yield* TestClock.adjust("1 second");
      yield* settled(3);
    }),
  ),
);

test(
  "opening a dashboard waits for the saved interval once a fifth of GitHub's limit is left",
  testEffect(() =>
    Effect.gen(function* () {
      const { allowance, answerReadsWith, open, page, polling, requests, settled } = yield* setUp([
        "orchard/pump",
      ]);

      yield* SubscriptionRef.set(polling, { ...defaultPollingSettings, githubSeconds: 600 });
      allowance.remaining = 999;
      yield* open;
      yield* settled(1);

      assert.equal((yield* page).limited, false);
      yield* TestClock.adjust("9 minutes");
      yield* open;
      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, 1);

      answerReadsWith(() => new Response("Bad gateway", { status: 502 }));
      yield* TestClock.adjust("2 seconds");
      yield* settled(3);

      yield* TestClock.adjust("9 minutes");
      yield* open;
      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, 3);
    }),
  ),
);

test(
  "low quota only warns for old readings and shows when the hub will try again",
  testEffect(() =>
    Effect.gen(function* () {
      const { allowance, open, page, settled } = yield* setUp(
        Array.from({ length: 81 }, (_, index) => `orchard/tree-${index}`),
      );

      allowance.remaining = 999;
      yield* open;
      yield* settled(1);
      const first = yield* page;
      assert.equal(first.limited, false);
      assert.equal(first.retryAt, undefined);

      yield* TestClock.adjust("45 minutes");
      yield* settled(4);
      const later = yield* page;
      assert.equal(later.limited, true);
      assert(first.latestReadAt);
      assert.deepEqual(later.oldestStaleAt, first.latestReadAt);
      assert.deepEqual(later.retryAt, DateTime.makeUnsafe(3600000));
    }),
  ),
);

test(
  "a low allowance still refreshes busy repos and stops after one extra page",
  testEffect(() =>
    Effect.gen(function* () {
      const path = "orchard/pump";
      const { allowance, open, page, repositories, requests, settled } = yield* setUp([path]);

      const setCount = (length: number) =>
        repositories.set(path, {
          open: Array.from({ length }, (_, index) => ({ number: index + 1, branch: "change" })),
        });

      setCount(11);
      yield* open;
      yield* settled(1);
      assert.equal((yield* page).total, 11);
      allowance.remaining = 999;
      setCount(12);
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* page).total, 12);
      setCount(111);
      yield* TestClock.adjust("15 minutes");
      assert.equal(requests.length, 6);
      assert.equal((yield* page).total, 12);
    }),
  ),
);

test(
  "an idle hub tells clients the hourly check time when its allowance is low",
  testEffect(() =>
    Effect.gen(function* () {
      const { allowance, page, requests, settled } = yield* setUp(["orchard/pump"]);
      allowance.remaining = 999;
      yield* settled(1);
      yield* TestClock.adjust("45 minutes");

      assert.equal((yield* page).limited, true);
      assert.deepEqual((yield* page).retryAt, DateTime.makeUnsafe(3600000));
      yield* TestClock.adjust("15 minutes");
      assert.equal(requests.length, 2);
    }),
  ),
);

test(
  "a batch of 20 repos costs about four points before paging only busy repos",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 20 }, (_, index) => `orchard/tree-${index}`);
      const { open, requests, repositories, settled, page } = yield* setUp(paths);

      for (const [index, length] of [10, 11, 111].entries()) {
        repositories.set(`orchard/tree-${index}`, {
          open: Array.from({ length }, (_, number) => ({ number: number + 1, branch: "change" })),
        });
      }

      yield* open;
      yield* settled(1);

      assert.deepEqual(
        requests.map(({ pageSizes }) => pageSizes),
        [paths.map(() => 10), [100, 100], [100]],
      );
      const [first, second, third] = requests;
      assert(first && second && third);
      assert.deepEqual(second.asked.toSorted(), ["orchard/tree-1", "orchard/tree-2"]);
      assert.deepEqual(third.asked, ["orchard/tree-2"]);
      const connections = first.query.match(/\b(?:first|last)\s*:/gu)?.length ?? 0;
      const nested = connections - first.asked.length;
      assert.deepEqual(
        first.pageSizes.map((size) => 1 + size * nested),
        paths.map(() => 21),
      );
      assert.equal((yield* page).total, 132);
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
      const { numbers, open, owners, reading, repositories, settled } = yield* setUp([
        "orchard/gate",
        "orchard/pump",
      ]);

      repositories.set("orchard/gate", { open: [{ number: 1, branch: "hinge" }] });
      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      yield* open;
      yield* settled(1);
      const first = yield* reading("orchard/gate");

      repositories.delete("orchard/gate");
      repositories.set("orchard/pump", { open: [{ number: 3, branch: "seal" }] });
      yield* TestClock.adjust("2 minutes");

      yield* settled(2);
      assert.deepEqual((yield* owners)[0]?.unreadable, ["orchard/gate"]);
      assert.deepEqual(yield* numbers("orchard/gate"), [1]);
      assert.deepEqual(yield* numbers("orchard/pump"), [3]);
      assert.deepEqual(yield* reading("orchard/gate"), first);
    }),
  ),
);

test(
  "with no dashboard open, repos GitHub keeps failing to read are retried within minutes until it says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, status, settled } = yield* setUp(
        ["orchard/pump", "acorn/hive"],
        [connected("orchard")],
      );

      yield* settled(1);
      answerReadsWith((asked) =>
        asked.includes("acorn/hive") ? new Response("", { status: 502 }) : null,
      );
      yield* TestClock.adjust("63 minutes");
      assert.equal((yield* status).failure, null);
      yield* TestClock.adjust("26 minutes");
      assert.equal(
        (yield* status).failure,
        "Pull requests may be out of date. The hub will try again.",
      );

      answerReadsWith(() => null);
      yield* TestClock.adjust("13 minutes");
      assert.equal((yield* status).failure, null);
    }),
  ),
);

test(
  "a token without any repos on the fleet is still checked, so GitHub refusing it is noticed",
  testEffect(() =>
    Effect.gen(function* () {
      const refused = connected("orchard", "github_pat_weed");
      const { settled } = yield* setUp([], [refused]);
      assert.deepEqual((yield* settled(1)).rejected, [refused]);
    }),
  ),
);

test(
  "the hub retries only the batch GitHub missed after a short pause",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, requests, status } = yield* setUp(
        ["orchard/pump", "meadow/hive"],
        [connected("orchard"), connected("meadow")],
      );

      answerReadsWith(() => (requests.length === 2 ? new Response("", { status: 502 }) : null));
      yield* open;
      yield* TestClock.adjust("500 millis");
      assert.equal(requests.length, 2);
      yield* TestClock.adjust("500 millis");
      assert.deepEqual(
        requests.map(({ asked }) => asked),
        [["orchard/pump"], ["meadow/hive"], ["meadow/hive"]],
      );
      assert.equal((yield* status).failure, null);
      assert((yield* status).checkedAt !== null);
    }),
  ),
);

test(
  "three consecutive rounds with a missed batch warn without advancing the last successful read",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, reading, repositories, requests, status, settled } =
        yield* setUp(["orchard/pump", "meadow/hive"], [connected("orchard"), connected("meadow")]);

      repositories.set("meadow/hive", { id: "hive", open: [] });
      repositories.set("orchard/pump", { id: "pump", open: [] });
      yield* open;
      const { checkedAt } = yield* settled(2);
      assert(checkedAt !== null);
      const previous = yield* reading("orchard/pump");

      for (const code of [502, 503, 504]) {
        answerReadsWith((asked) =>
          asked.includes("orchard/pump") ? new Response("", { status: code }) : null,
        );
        const before = requests.length;
        yield* TestClock.adjust("121 seconds");
        const current = yield* status;
        assert.deepEqual(current.checkedAt, checkedAt);
        assert.deepEqual(yield* reading("orchard/pump"), previous);
        const latest = yield* settled(requests.length);
        assert.equal(fleetReading(latest, keyOf("orchard/pump"))?.repositoryId, undefined);
        assert.equal(fleetReading(latest, keyOf("meadow/hive"))?.repositoryId, "hive");
        const fresh = yield* reading("meadow/hive");
        assert(fresh && DateTime.isGreaterThan(fresh.readAt, checkedAt));
        assert.equal(requests.length - before, 3);
        assert.equal(
          current.failure,
          code === 504 ? "Pull requests may be out of date. The hub will try again." : null,
        );
      }

      answerReadsWith(() => null);
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* status).failure, null);
      const recovered = (yield* status).checkedAt;
      assert(recovered && DateTime.isGreaterThan(recovered, checkedAt));
      answerReadsWith(() => Promise.reject(new Error("Connection reset")));
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* status).failure, null);
      assert.deepEqual((yield* status).checkedAt, recovered);
    }),
  ),
);

test(
  "rounds that skip a failing repo neither count as misses nor clear its warning",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 100 }, (_, index) => `orchard/tree-${index}`);
      const { answerReadsWith, open, status, requests } = yield* setUp(paths);
      answerReadsWith((asked) =>
        asked.includes("orchard/tree-0") ? new Response("", { status: 500 }) : null,
      );
      yield* open;
      yield* TestClock.adjust("4 minutes");
      assert.equal((yield* status).failure, null);
      assert((yield* status).checkedAt !== null);
      yield* TestClock.adjust("2 minutes");
      assert.equal(requests.filter(({ asked }) => asked.includes("orchard/tree-0")).length, 3);
      assert.equal(
        (yield* status).failure,
        "Pull requests may be out of date. The hub will try again.",
      );

      answerReadsWith(() => null);
      yield* TestClock.adjust("2 minutes");
      assert((yield* status).failure !== null);
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* status).failure, null);
    }),
  ),
);

test(
  "a gateway error cannot hide denied access or override a rate limit",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, requests, status } = yield* setUp(
        ["orchard/pump", "meadow/hive"],
        [connected("orchard"), connected("meadow")],
      );

      answerReadsWith(
        (asked) => new Response("", { status: asked.includes("orchard/pump") ? 403 : 502 }),
      );
      yield* open;
      yield* TestClock.adjust("1 second");
      assert.equal(requests.length, 3);
      assert.equal((yield* status).failure, "GitHub denied access. Check the token's permissions.");

      answerReadsWith(() => new Response("", { status: 503, headers: { "retry-after": "120" } }));
      yield* TestClock.adjust("121 seconds");
      assert.equal(requests.length, 5);
      assert.equal(
        (yield* status).failure,
        "GitHub asked the hub to wait before it reads any more.",
      );
    }),
  ),
);

for (const status of [403, 404, 429]) {
  test(
    `a GitHub ${status} keeps open pull requests without claiming they're ready`,
    testEffect(() =>
      Effect.gen(function* () {
        const { answerReadsWith, open, page, repositories, settled } = yield* setUp([
          "orchard/pump",
        ]);

        repositories.set("orchard/pump", { id: "pump", open: [{ number: 2, branch: "valve" }] });
        yield* open;
        yield* settled(1);
        assert.equal((yield* page).rows[0]?.status, "ready");
        answerReadsWith(() => new Response("", { status }));
        yield* TestClock.adjust("2 minutes");
        yield* settled(2);
        assert.equal((yield* page).rows[0]?.status, "unknown");
      }),
    ),
  );
}

test(
  "an outage and then an expired token keep the last answers and when they were read",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, owners, page, reading, repositories, settled } = yield* setUp([
        "orchard/pump",
      ]);

      repositories.set("orchard/pump", { id: "pump", open: [{ number: 2, branch: "valve" }] });
      yield* open;
      const { checkedAt } = yield* settled(1);
      const read = yield* reading("orchard/pump");

      assert.equal((yield* page).rows[0]?.status, "ready");
      answerReadsWith(() => new Response("Bad gateway", { status: 502 }));
      yield* TestClock.adjust("121 seconds");
      const outage = yield* settled(3);
      assert.equal(outage.failure, null);
      assert.equal((yield* page).rows[0]?.status, "unknown");

      answerReadsWith(() => Response.json({ message: "Bad credentials" }, { status: 401 }));
      yield* TestClock.adjust("2 minutes");
      const expired = yield* settled(4);
      assert.equal((yield* owners)[0]?.token?.rejected, true);
      assert.deepEqual(yield* reading("orchard/pump"), read);
      assert.deepEqual(expired.checkedAt, checkedAt);
      assert.equal((yield* page).rows[0]?.status, "unknown");
    }),
  ),
);

test(
  "the hub waits as long as GitHub asks",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, mobile, open, page, requests, settled } = yield* setUp([
        "orchard/pump",
      ]);

      answerReadsWith(() =>
        Response.json(
          { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
          { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "3600" } },
        ),
      );
      yield* open;
      const { failure } = yield* settled(1);
      assert.equal(failure?.reason, "RateLimited");
      assert.match(yield* page, {
        limited: true,
        pending: 1,
        retryAt: DateTime.makeUnsafe(3600000),
      });

      yield* TestClock.adjust("30 minutes");
      yield* mobile;
      yield* open;
      yield* TestClock.adjust("29 minutes");
      assert.equal(requests.length, 1);
      yield* TestClock.adjust("1 minute");
      yield* settled(2);
    }),
  ),
);

test(
  "opening a dashboard waits for the interval while GitHub refuses requests",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, requests, settled } = yield* setUp(["orchard/pump"]);
      answerReadsWith(() => Response.json({ errors: [{ message: "Secondary rate limit" }] }));
      yield* open;
      yield* settled(1);

      yield* TestClock.adjust("14 minutes");
      yield* open;
      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, 1);

      yield* TestClock.adjust("1 second");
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
      yield* TestClock.adjust("1 second");

      const { checkedAt, failure, repositories } = yield* SubscriptionRef.get(readings);
      assert.equal(failure, null);
      assert.equal(repositories.size, 25);
      assert(checkedAt !== null);
    }),
  ),
);

test(
  "other people's pull requests on public repositories are left out, and a fork's branch never looks like a local one",
  testEffect(() =>
    Effect.gen(function* () {
      const { numbers, open, reading, repositories, settled } = yield* setUp([
        "orchard/pump",
        "orchard/shared",
        "strangers/plough",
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
      repositories.set("orchard/shared", {
        permission: "READ",
        open: [{ number: 4, branch: "furrow" }],
      });
      yield* open;

      yield* settled(1);
      assert.deepEqual(yield* numbers("strangers/plough"), [8]);
      assert.deepEqual(yield* numbers("orchard/shared"), [4]);

      const pump = yield* reading("orchard/pump");
      assert.deepEqual(
        pump?.pullRequests.map(({ branch }) => branch),
        ["stranger:main"],
      );
    }),
  ),
);

test(
  "the hub stops asking about an ignored owner and forgets its pull requests, until it's no longer ignored",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, numbers, open, owners, repositories, requests, settled } = yield* setUp([
        "orchard/pump",
        "meadow/hive",
        "meadow/gate",
      ]);

      repositories.set("meadow/gate", { private: false, open: [{ number: 5, branch: "hinge" }] });
      yield* open;
      yield* settled(1);
      const [meadow] = yield* owners;
      assert.deepEqual<unknown>([meadow?.owner, meadow?.unreadable], ["meadow", ["meadow/hive"]]);
      assert.deepEqual(yield* numbers("meadow/gate"), [5]);

      const change = (ignored: boolean) =>
        SubscriptionRef.update(connection, (settings) =>
          changeIgnoredOwners(settings, { owner: GithubOwner.make("meadow"), ignored }),
        );

      yield* change(true);
      yield* settled(2);
      assert.deepEqual(requests[1]?.asked, ["orchard/pump"]);
      assert.deepEqual<unknown>(
        (yield* owners).map(({ owner }) => owner),
        ["orchard"],
      );
      assert.equal(yield* numbers("meadow/gate"), undefined);

      yield* change(false);
      yield* settled(3);
      assert.deepEqual((yield* owners)[0]?.unreadable, ["meadow/hive"]);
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
        Stream.map((latest) => latest.repositories.size),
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

test(
  "each owner's own token reads its repositories, and a refused one stops nobody else's",
  testEffect(() =>
    Effect.gen(function* () {
      const { numbers, open, owners, repositories, requests, settled, tokenOwners } = yield* setUp(
        ["gardener/shed", "meadow/hive", "orchard/pump", "strangers/plough"],
        [connected("gardener"), connected("orchard")],
      );

      tokenOwners.delete("github_pat_gardener");
      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });

      repositories.set("strangers/plough", {
        private: false,
        open: [{ number: 9, branch: "share", mine: true }],
      });
      yield* open;
      const { checkedAt } = yield* settled(2);
      assert(checkedAt !== null);

      assert.deepEqual(yield* numbers("orchard/pump"), [2]);
      assert.deepEqual(yield* numbers("strangers/plough"), [9]);
      assert.deepEqual<unknown>(yield* owners, [
        {
          owner: "gardener",
          token: { login: "gardener", rejected: true, expiresAt: null },
          read: 0,
          unreadable: [],
        },
        { owner: "meadow", token: null, read: 0, unreadable: ["meadow/hive"] },
        {
          owner: "orchard",
          token: { login: "gardener", rejected: false, expiresAt: null },
          read: 1,
          unreadable: [],
        },
      ]);
      assert(
        !requests.some(({ tokenOwner, asked }) => tokenOwner && asked.includes("gardener/shed")),
      );
    }),
  ),
);

test(
  "a token saved under the wrong owner moves to the one whose private repositories it reads",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, numbers, open, owners, repositories } = yield* setUp(
        ["gardener/shed", "orchard/pump"],
        [connected("gardener", "github_pat_orchard")],
      );

      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      yield* open;

      yield* SubscriptionRef.changes(connection).pipe(
        Stream.filter((saved) => saved?.connections[0]?.owner === "orchard"),
        Stream.runHead,
      );

      assert.deepEqual(yield* numbers("orchard/pump"), [2]);
      assert.deepEqual<unknown>(
        (yield* owners).map(({ owner, token, unreadable }) => [owner, token !== null, unreadable]),
        [
          ["gardener", false, ["gardener/shed"]],
          ["orchard", true, []],
        ],
      );
    }),
  ),
);

test(
  "a token doesn't move to an owner someone is ignoring as GitHub answers",
  testEffect(() =>
    Effect.gen(function* () {
      const connections = [connected("gardener", "github_pat_meadow")];

      const { connection, open, settled } = yield* setUp(
        ["gardener/shed", "meadow/hive"],
        connections,
      );

      const saved = yield* Deferred.make<void>();

      const ignoring = yield* SubscriptionRef.updateEffect(connection, (settings) =>
        Effect.as(
          Deferred.await(saved),
          changeIgnoredOwners(settings, { owner: GithubOwner.make("meadow"), ignored: true }),
        ),
      ).pipe(Effect.forkScoped);

      yield* open;
      yield* settled(1);
      yield* Effect.promise(() => setImmediate());
      yield* Deferred.succeed(saved, undefined);
      yield* Fiber.join(ignoring);
      yield* Effect.promise(() => setImmediate());

      assert.deepEqual<unknown>(yield* SubscriptionRef.get(connection), {
        connections,
        ignored: ["meadow"],
      });
    }),
  ),
);

test(
  "removing one owner's token forgets what it read and keeps the others' answers",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, connection, numbers, open, repositories, settled } = yield* setUp(
        ["meadow/hive", "orchard/pump"],
        [connected("orchard"), connected("meadow")],
      );

      repositories.set("meadow/hive", { open: [{ number: 5, branch: "queen" }] });
      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      yield* open;
      yield* settled(2);
      assert.deepEqual(yield* numbers("meadow/hive"), [5]);

      answerReadsWith(() => new Response("Bad gateway", { status: 502 }));
      yield* SubscriptionRef.set(connection, { connections: [connected("orchard")], ignored: [] });
      yield* TestClock.adjust("1 second");
      yield* settled(4);

      assert.equal(yield* numbers("meadow/hive"), undefined);
      assert.deepEqual(yield* numbers("orchard/pump"), [2]);
    }),
  ),
);

test(
  "GitHub asking one owner's token to wait stops nobody else's, and the longest wait counts",
  testEffect(() =>
    Effect.gen(function* () {
      const {
        answerReadsWith,
        numbers,
        open,
        owners,
        repositories,
        requests,
        settled,
        tokenOwners,
      } = yield* setUp(
        ["gardener/shed", "meadow/hive", "orchard/pump"],
        [connected("gardener"), connected("orchard"), connected("meadow")],
      );

      tokenOwners.delete("github_pat_meadow");
      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      answerReadsWith((asked) =>
        asked.includes("gardener/shed")
          ? new Response("", { status: 403, headers: { "retry-after": "3600" } })
          : null,
      );
      yield* open;
      const { failure } = yield* settled(3);

      assert.equal(failure?.reason, "RateLimited");
      assert.deepEqual(yield* numbers("orchard/pump"), [2]);
      assert.deepEqual(
        (yield* owners).map(({ token }) => token?.rejected),
        [false, true, false],
      );

      answerReadsWith((asked) =>
        asked.includes("gardener/shed")
          ? new Response("", { status: 403, headers: { "retry-after": "3600" } })
          : new Response("", { status: 502 }),
      );
      yield* TestClock.adjust("1 hour");
      yield* TestClock.adjust("59 minutes");
      assert.equal(requests.length, 7);
    }),
  ),
);

test(
  "a second token saved under the wrong owner moves too, and an unreadable repository keeps its last answer",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, numbers, open, repositories, requests, settled } = yield* setUp(
        ["gardener/shed", "orchard/pump", "strangers/plough"],
        [connected("gardener"), connected("meadow", "github_pat_orchard")],
      );

      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      repositories.set("strangers/plough", {
        private: false,
        open: [{ number: 9, branch: "share", mine: true }],
      });
      yield* open;

      yield* SubscriptionRef.changes(connection).pipe(
        Stream.filter((saved) => saved?.connections[1]?.owner === "orchard"),
        Stream.runHead,
      );

      yield* settled(4);
      assert.deepEqual(yield* numbers("orchard/pump"), [2]);
      assert.deepEqual(yield* numbers("strangers/plough"), [9]);

      repositories.delete("strangers/plough");
      const before = requests.length;
      yield* TestClock.adjust("2 minutes");
      yield* settled(before + 2);
      assert.deepEqual(yield* numbers("strangers/plough"), [9]);
    }),
  ),
);

test(
  "pull requests show while GitHub still hasn't said when the token expires",
  testEffect(() =>
    Effect.gen(function* () {
      const { expiryRead, numbers, open, settled, tokenExpiries } = yield* setUp(["orchard/pump"]);
      const expiry = Promise.withResolvers<string>();

      tokenExpiries.set("github_pat_orchard", expiry.promise);
      yield* open;
      yield* settled(1);
      assert.deepEqual(yield* numbers("orchard/pump"), []);

      expiry.resolve("2027-01-04 09:30:00 +1000");
      yield* expiryRead("github_pat_orchard");
    }),
  ),
);

test(
  "GitHub is asked once when each token expires, and says nothing for a token that never does",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, expiryRead, expiryRequests, open, owners, settled, tokenExpiries } =
        yield* setUp(["orchard/pump", "meadow/gate"], [connected("orchard"), connected("meadow")]);

      tokenExpiries.set("github_pat_orchard", "2027-01-04 09:30:00 +1000");
      yield* open;
      yield* expiryRead("github_pat_orchard");
      yield* expiryRead("github_pat_meadow");

      const expiries = owners.pipe(
        Effect.map((shown) =>
          shown.map(({ owner, token }) => [
            owner,
            token?.expiresAt ? DateTime.formatIso(token.expiresAt) : null,
          ]),
        ),
      );

      const expected = [
        ["meadow", null],
        ["orchard", "2027-01-03T23:30:00.000Z"],
      ];

      assert.deepEqual<unknown>(yield* expiries, expected);

      yield* TestClock.adjust("2 minutes");
      yield* settled(4);
      assert.deepEqual<unknown>(yield* expiries, expected);
      assert.equal(expiryRequests.length, 2);

      yield* SubscriptionRef.set(connection, {
        connections: [connected("orchard", "github_pat_gardener"), connected("meadow")],
        ignored: [],
      });
      yield* expiryRead("github_pat_gardener");
      assert.deepEqual(new Set(expiryRequests), new Set(["gardener", "meadow", "orchard"]));
      assert.equal(expiryRequests.length, 3);
    }),
  ),
);

test(
  "a thousand repos share a bounded rotation even with a dashboard open for an hour",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 1000 }, (_, index) => `orchard/tree-${index}`);
      const { open, requests, settled, expiryRequests } = yield* setUp(paths);
      yield* open;
      yield* settled(3);
      yield* TestClock.adjust("59 minutes");
      assert.equal(requests.length, 90);
      assert.equal(expiryRequests.length, 1);
      assert.equal(new Set(requests.flatMap((request) => request.asked)).size, 1000);
    }),
  ),
);

test(
  "a low allowance stops the remaining batches immediately",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, settled, allowance } = yield* setUp(
        Array.from({ length: 65 }, (_, index) => `orchard/tree-${index}`),
      );

      allowance.remaining = 998;
      yield* open;
      yield* settled(1);
      assert.equal(requests.length, 1);
    }),
  ),
);

test(
  "a sole user sees direct requests from later pages when multiple tokens share one account",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, fleet, connection } = yield* setUp(
        ["orchard/pump", "meadow/tree"],
        [connected("orchard"), connected("meadow")],
      );

      repositories.set("orchard/pump", {
        open: Array.from({ length: 101 }, (_, index) => ({
          number: index + 1,
          branch: "change",
          mine: index === 0,
          review: index === 100,
        })),
      });
      yield* open;
      const readings = yield* settled(1);

      const configuration = yield* SubscriptionRef.get(connection);
      const now = yield* DateTime.now;

      const personal = (sole: boolean, settings = configuration) =>
        pullRequestPage(
          fleet,
          { filter: "personal", query: "", page: 0, machine: null, repositories: null },
          { user, id: null, login: null, sole },
          settings,
          readings,
          now,
          { demo: false },
        );

      const other = UserId.make("45c6a138-eee9-4322-a4bd-b2ca28531179");
      assert.equal(
        personal(true, {
          connections: [{ ...connected("orchard"), verified: { user: other, id: "gardener-id" } }],
          ignored: [],
        }).identified,
        false,
      );
      const remaining = personal(false);
      assert.equal(remaining.identified, false);
      assert.equal(remaining.rows.length, 50);
      const page = personal(true);
      assert.equal(page.partial, 0);
      assert.equal(page.total, 101);
      assert.deepEqual(
        page.rows.map((row) => row.number),
        [101, 1],
      );
    }),
  ),
);

test(
  "a restricted partial page replaces an older unrestricted reading",
  testEffect(() =>
    Effect.gen(function* () {
      const path = "orchard/pump";

      const { open, settled, repositories, reading, allowance, answerReadsWith } = yield* setUp([
        path,
      ]);

      repositories.set(path, {
        private: false,
        permission: "WRITE",
        open: [
          { number: 1, branch: "other" },
          { number: 2, branch: "mine", mine: true },
        ],
      });
      yield* open;
      yield* settled(1);
      assert.match(yield* reading(path), {
        onlyOwn: false,
        pullRequests: [{ number: 1 }, { number: 2 }],
      });

      repositories.set(path, {
        private: false,
        permission: "READ",
        open: Array.from({ length: 111 }, (_, index) => ({
          number: index + 1,
          branch: "change",
          mine: index === 1,
        })),
      });
      allowance.remaining = 999;
      yield* TestClock.adjust("2 minutes");
      yield* settled(3);
      assert.match(yield* reading(path), {
        onlyOwn: true,
        pullRequests: [{ number: 2 }],
      });

      allowance.remaining = 4999;
      yield* TestClock.adjust("15 minutes");
      yield* settled(6);
      repositories.set(path, {
        private: false,
        permission: "WRITE",
        open: [{ number: 1, branch: "other" }],
      });
      yield* TestClock.adjust("2 minutes");
      yield* settled(7);
      assert.match(yield* reading(path), {
        onlyOwn: false,
        pullRequests: [{ number: 1 }],
      });

      repositories.set(path, {
        private: false,
        permission: "READ",
        open: Array.from({ length: 101 }, (_, index) => ({
          number: index + 1,
          branch: "change",
          mine: index === 1,
        })),
      });
      let pages = 0;

      answerReadsWith(() =>
        ++pages === 2
          ? Response.json({
              data: { repository0: null },
              errors: [{ type: "FORBIDDEN", path: ["repository0"] }],
            })
          : null,
      );
      yield* TestClock.adjust("2 minutes");
      yield* settled(9);
      assert.match(yield* reading(path), {
        onlyOwn: true,
        pullRequests: [{ number: 2 }],
      });
    }),
  ),
);

test(
  "a failed continuation only invalidates the unfinished repository's rename",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, settled, repositories } = yield* setUp([
        "orchard/pump",
        "orchard/fence",
      ]);

      repositories.set("orchard/pump", {
        id: "pump",
        open: Array.from({ length: 101 }, (_, index) => ({ number: index + 1, branch: "change" })),
      });
      repositories.set("orchard/fence", { id: "fence", open: [] });
      answerReadsWith((asked) => (asked.length === 1 ? new Response("", { status: 503 }) : null));
      yield* open;
      yield* TestClock.adjust("2 seconds");
      const latest = yield* settled(3);
      assert.equal(fleetReading(latest, keyOf("orchard/fence"))?.repositoryId, "fence");
      assert.equal(fleetReading(latest, keyOf("orchard/pump"))?.repositoryId, undefined);
    }),
  ),
);

test(
  "a rate-limited continuation preserves the repos that read all their pulls",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerReadsWith, open, settled, repositories, numbers } = yield* setUp([
        "orchard/pump",
        "orchard/fence",
      ]);

      repositories.set("orchard/pump", {
        open: Array.from({ length: 101 }, (_, index) => ({
          number: index + 1,
          branch: "change",
        })),
      });
      repositories.set("orchard/fence", { open: [{ number: 112, branch: "gate" }] });
      answerReadsWith((asked) =>
        asked.length === 1
          ? Response.json({ errors: [{ message: "Secondary rate limit" }] })
          : null,
      );

      yield* open;
      assert.equal((yield* settled(2)).failure?.reason, "RateLimited");
      assert.deepEqual(yield* numbers("orchard/fence"), [112]);
    }),
  ),
);

test(
  "three failed batches leave a turn for the rest of a large fleet",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 80 }, (_, index) => `orchard/tree-${index}`);
      const { answerReadsWith, open, requests } = yield* setUp(paths);
      answerReadsWith((asked) =>
        asked.includes("orchard/tree-60") ? null : new Response("", { status: 502 }),
      );
      yield* open;
      yield* TestClock.adjust("3 seconds");
      assert.equal(requests.length, 6);
      yield* TestClock.adjust("3 minutes");
      assert(requests.some(({ asked }) => asked.includes("orchard/tree-60")));
    }),
  ),
);

test(
  "a failed review field keeps its previous reading while a sibling alias refreshes",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, numbers, reading, page } = yield* setUp([
        "orchard/tree",
        "orchard/pump",
      ]);

      repositories.set("orchard/tree", { open: [{ number: 7, branch: "old", review: true }] });
      yield* open;
      yield* settled(1);
      const before = yield* reading("orchard/tree");
      repositories.set("orchard/tree", { open: [{ number: 8, branch: "new" }], fieldError: true });
      repositories.set("orchard/pump", { open: [{ number: 9, branch: "new" }] });
      yield* TestClock.adjust("2 minutes");
      const latest = yield* settled(2);
      assert.deepEqual(yield* reading("orchard/tree"), before);
      assert.equal(latest.repositories.get(keyOf("orchard/tree"))?.readable, false);
      assert.equal((yield* page).unavailable, 0);
      assert.deepEqual(yield* numbers("orchard/pump"), [9]);
    }),
  ),
);

test(
  "a rename under the same owner keeps pull requests and checks at the old project key",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, fleet, connection, owners } = yield* setUp([
        "orchard/tree",
        "orchard/grove",
      ]);

      repositories.set("orchard/tree", {
        canonical: "Orchard/Grove",
        id: "grove-id",
        open: [{ number: 1, branch: "change" }],
      });
      repositories.set("orchard/grove", {
        id: "grove-id",
        open: [{ number: 1, branch: "change" }],
      });
      yield* open;
      const latest = yield* settled(1);

      const oldKey = keyOf("orchard/tree");
      const grove = keyOf("orchard/grove");
      assert.equal(fleetReading(latest, oldKey)?.repositoryId, "grove-id");
      assert.equal(fleetReading(latest, grove)?.repositoryId, "grove-id");
      const saved = yield* SubscriptionRef.get(connection);
      assert(saved);
      const now = yield* DateTime.now;

      const pageFor = (allowed?: ReadonlySet<string>) =>
        pullRequestPage(
          fleet,
          { filter: "all", query: "", page: 0, machine: null, repositories: null },
          null,
          saved,
          latest,
          now,
          { demo: false, allowed },
        );

      assert.equal(pageFor().total, 1);
      const page = pageFor(new Set([keyOf("orchard/tree")]));
      assert.deepEqual(
        page.rows.map((row) => [row.repository, row.url, row.checks]),
        [[keyOf("orchard/tree"), "https://github.com/orchard/grove/pull/1", "SUCCESS"]],
      );
      assert.equal(page.unavailable, 0);
      assert.equal((yield* owners)[0]?.read, 1);
      assert.deepEqual(githubStatus(saved, latest).moves, [
        { path: "orchard/tree", renamedTo: "Orchard/Grove" },
      ]);
      assert.deepEqual((yield* owners)[0]?.unreadable, []);
    }),
  ),
);

test(
  "a partial review reading still confirms a rename and keeps the last complete pull requests",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, connection, numbers, fleet } = yield* setUp([
        "orchard/tree",
      ]);

      repositories.set("orchard/tree", {
        canonical: "orchard/sapling",
        open: [{ number: 1, branch: "change" }],
      });
      yield* open;
      yield* settled(1);
      repositories.set("orchard/tree", {
        canonical: "orchard/grove",
        fieldError: true,
        open: [{ number: 2, branch: "other" }],
      });
      yield* TestClock.adjust("2 minutes");
      const latest = yield* settled(2);
      const saved = yield* SubscriptionRef.get(connection);
      assert(saved);
      const status = githubStatus(saved, latest);
      assert.deepEqual(status.moves, [{ path: "orchard/tree", renamedTo: "orchard/grove" }]);
      assert.deepEqual(status.owners[0]?.unreadable, []);
      assert.deepEqual(yield* numbers("orchard/tree"), [1]);

      const page = pullRequestPage(
        fleet,
        { filter: "all", query: "", page: 0, machine: null, repositories: null },
        null,
        saved,
        latest,
        yield* DateTime.now,
        { demo: false },
      );

      assert.equal(page.rows[0]?.url, "https://github.com/orchard/grove/pull/1");
      assert.equal(page.rows[0]?.status, "unknown");
    }),
  ),
);

test(
  "a transferred repository cannot publish a pull request under the old project key",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, numbers, owners, connection, answerReadsWith, fleet } =
        yield* setUp(["orchard/tree"]);

      repositories.set("orchard/tree", { open: [{ number: 2, branch: "main" }] });
      yield* open;
      yield* settled(1);
      assert.deepEqual(yield* numbers("orchard/tree"), [2]);
      repositories.set("orchard/tree", {
        canonical: "other/tree",
        open: [{ number: 1, branch: "change" }],
      });
      answerReadsWith(() =>
        Response.json({
          data: { repository0: { nameWithOwner: "other/tree", pullRequests: null } },
          errors: [{ path: ["repository0", "pullRequests"], type: "FORBIDDEN" }],
        }),
      );
      yield* TestClock.adjust("2 minutes");
      const latest = yield* settled(2);
      const saved = yield* SubscriptionRef.get(connection);
      assert(saved);
      assert.deepEqual(githubStatus(saved, latest).moves, [
        { path: "orchard/tree", renamedTo: null },
      ]);

      const page = pullRequestPage(
        fleet,
        { filter: "all", query: "", page: 0, machine: null, repositories: null },
        null,
        saved,
        latest,
        yield* DateTime.now,
        { demo: false },
      );

      assert.deepEqual(page.transferred, ["orchard/tree"]);
      assert.deepEqual(page.rows, []);
      assert.equal(yield* numbers("orchard/tree"), undefined);
      answerReadsWith(null);
      yield* TestClock.adjust("2 minutes");
      yield* settled(3);
      assert.equal(yield* numbers("orchard/tree"), undefined);
      assert.deepEqual((yield* owners)[0]?.unreadable, []);
    }),
  ),
);

test(
  "an access denial without throttling evidence is not a rate limit",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, answerReadsWith } = yield* setUp(["orchard/tree"]);
      answerReadsWith(() => new Response("", { status: 403 }));
      yield* open;
      assert.equal((yield* settled(1)).failure?.reason, "Unavailable");
    }),
  ),
);

test(
  "an idle connection still gets an expiry check",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, expiryRequests } = yield* setUp([]);
      yield* open;
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(expiryRequests, ["orchard"]);
    }),
  ),
);

test(
  "owners without a matching token get another turn after a full batch of denials",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 120 }, (_, index) =>
        index === 0 ? "meadow/tree-0" : `hills/tree-${index}`,
      );

      const { open, requests, settled, numbers, repositories } = yield* setUp(paths, [
        connected("gardener"),
        connected("other", "github_pat_meadow"),
      ]);

      repositories.set("meadow/tree-0", { open: [{ number: 1, branch: "change" }] });
      yield* open;
      yield* settled(3);
      yield* TestClock.adjust("10 minutes");
      assert(
        requests.some(
          ({ tokenOwner, asked }) => tokenOwner === "meadow" && asked.includes("meadow/tree-0"),
        ),
      );
      assert.deepEqual(yield* numbers("meadow/tree-0"), [1]);
    }),
  ),
);

test(
  "a verified person's direct requests survive the public repo restriction without widening the fleet reading",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, connection, fleet, repositories } = yield* setUp(["orchard/gate"]);
      repositories.set("orchard/gate", {
        private: false,
        permission: "READ",
        open: [
          { number: 1, branch: "review", review: true },
          { number: 2, branch: "unrelated" },
        ],
      });
      yield* open;
      const readings = yield* settled(1);
      assert.deepEqual(
        readings.repositories.get(keyOf("orchard/gate"))?.pullRequests?.pullRequests,
        [],
      );

      const page = pullRequestPage(
        fleet,
        { filter: "all", query: "", page: 0, machine: null, repositories: null },
        {
          sole: false,
          user,
          id: "gardener-id",
          login: "gardener",
        },
        yield* SubscriptionRef.get(connection),
        readings,
        yield* DateTime.now,
        { demo: false },
      );

      assert.equal(page.partial, 1);
      assert.deepEqual(
        page.rows.map((row) => [row.number, row.section]),
        [[1, "review"]],
      );
    }),
  ),
);

test(
  "a rejected token cannot strand an unassigned repo between working connections",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, repositories, numbers } = yield* setUp(
        ["meadow/gate"],
        [connected("orchard"), connected("expired"), connected("other", "github_pat_meadow")],
      );

      repositories.set("meadow/gate", { open: [{ number: 4, branch: "fix" }] });
      yield* open;
      yield* TestClock.adjust("1 second");
      assert.deepEqual(
        requests.slice(0, 3).map(({ tokenOwner }) => tokenOwner),
        ["orchard", undefined, "meadow"],
      );
      assert.deepEqual(yield* numbers("meadow/gate"), [4]);
    }),
  ),
);

test(
  "repeated field errors still refresh a repo with no complete reading",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, numbers, settled } = yield* setUp(["orchard/gate"]);

      const partial = (number: number) =>
        repositories.set("orchard/gate", { fieldError: true, open: [{ number, branch: "fix" }] });

      partial(1);
      yield* open;
      yield* settled(1);
      assert.deepEqual(yield* numbers("orchard/gate"), [1]);
      partial(2);
      yield* TestClock.adjust("2 minutes");
      const current = yield* settled(2);
      assert.deepEqual(yield* numbers("orchard/gate"), [2]);
      assert.equal(current.repositories.get(keyOf("orchard/gate"))?.details?.partial, true);
    }),
  ),
);

test(
  "an envelope denial without data or rate limit evidence reports access failure",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, answerReadsWith, settled } = yield* setUp(["orchard/gate"]);
      answerReadsWith(() =>
        Response.json({
          data: null,
          errors: [{ type: "FORBIDDEN", message: "Access restricted" }],
        }),
      );
      yield* open;
      assert.equal((yield* settled(1)).failure?.reason, "Unavailable");
    }),
  ),
);

test(
  "after a restart, unread repos wait their turn and only refused repos need access",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = Array.from({ length: 61 }, (_, index) => `orchard/tree-${index}`);

      const { page, connection, open, settled, repositories, owners } = yield* setUp([
        ...paths,
        "meadow/pump",
      ]);

      const settings = {
        connections: [connected("orchard")],
        ignored: [GithubOwner.make("meadow")],
      };

      yield* SubscriptionRef.set(connection, settings);
      repositories.delete("orchard/tree-0");

      assert.equal((yield* page).unavailable, 0);
      assert.equal((yield* page).pending, 61);
      yield* open;
      yield* settled(3);
      assert.equal((yield* page).pending, 1);
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* page).pending, 0);
      assert.equal((yield* page).unavailable, 1);
      assert.deepEqual((yield* owners)[0]?.unreadable, ["orchard/tree-0"]);
    }),
  ),
);

test(
  "a working token for another account prevents automatic identification even with no matching repositories",
  testEffect(() =>
    Effect.gen(function* () {
      const {
        fleet,
        connection,
        open,
        settled,
        viewers,
        requests,
        tokenOwners,
        tokenExpiries,
        expiryRead,
        readings,
        answerReadsWith,
      } = yield* setUp(["orchard/pump"], [connected("orchard"), connected("meadow")]);

      viewers.set("meadow", "bee");
      tokenExpiries.set("github_pat_meadow", "1970-01-01 01:30:00 +0000");
      yield* open;
      yield* settled(2);
      yield* expiryRead("github_pat_meadow");
      const configuration = yield* SubscriptionRef.get(connection);

      const page = Effect.fnUntraced(function* (minutes: number = 0) {
        return pullRequestPage(
          fleet,
          { filter: "personal", query: "", page: 0, machine: null, repositories: null },
          { user, id: null, login: null, sole: true },
          configuration,
          yield* SubscriptionRef.get(readings),
          DateTime.add(yield* DateTime.now, { minutes }),
          { demo: false },
        );
      });

      assert.equal((yield* page()).identified, false);
      assert.equal((yield* page(90)).identified, true);
      yield* TestClock.adjust("2 minutes");
      assert.equal(requests.length, 3);
      tokenOwners.delete("github_pat_meadow");
      yield* TestClock.adjust("1 hour");
      assert.equal((yield* page()).identified, true);
      assert.equal(requests.filter(({ asked }) => !asked.length).length, 2);

      tokenOwners.delete("github_pat_orchard");
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* page()).identified, false);
      tokenOwners.set("github_pat_orchard", "orchard");
      answerReadsWith(() => new Response("", { status: 502 }));
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* page()).identified, false);
    }),
  ),
);

test(
  "a hidden team name only makes that reviewer list partial",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page } = yield* setUp(["orchard/tree"]);
      yield* open;
      yield* settled(1);
      repositories.set("orchard/tree", {
        open: [
          { number: 1, branch: "team", team: null },
          { number: 2, branch: "clean" },
        ],
      });
      yield* TestClock.adjust("2 minutes");
      yield* settled(2);
      assert.deepEqual(
        (yield* page).rows.map((row) => [row.number, row.reviewers?.partial]),
        [
          [2, false],
          [1, true],
        ],
      );
    }),
  ),
);

test(
  "checks with the same label sort together",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, fleet, connection } = yield* setUp(["orchard/tree"]);
      repositories.set("orchard/tree", {
        open: ["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS"].map((checks, number) => ({
          number: number + 1,
          branch: checks,
          checks,
        })),
      });
      yield* open;
      const latest = yield* settled(1);

      const page = pullRequestPage(
        fleet,
        {
          filter: "all",
          query: "",
          page: 0,
          machine: null,
          repositories: null,
          sort: { by: "checks", descending: false },
        },
        null,
        yield* SubscriptionRef.get(connection),
        latest,
        yield* DateTime.now,
        { demo: false },
      );

      assert.deepEqual(
        page.rows.map((row) => row.checks),
        ["FAILURE", "ERROR", "SUCCESS", "EXPECTED", "PENDING"],
      );
    }),
  ),
);

test(
  "a withheld check keeps the merge state and leaves other pull requests intact",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page } = yield* setUp(["orchard/tree"]);
      repositories.set("orchard/tree", {
        id: "tree",
        checkError: "rollup",
        open: [
          { number: 1, branch: "blocked" },
          { number: 2, branch: "clean" },
          { number: 3, branch: "advanced", checksSha: "old" },
        ],
      });
      yield* open;
      yield* settled(1);
      assert.deepEqual(
        (yield* page).rows.map((row) => [row.number, row.status, row.mergeStateStatus, row.checks]),
        [
          [3, "approved", "CLEAN", null],
          [2, "ready", "CLEAN", "SUCCESS"],
          [1, "approved", "CLEAN", null],
        ],
      );
    }),
  ),
);

test(
  "a denied commit keeps new direct reviews visible and their checks unknown after a complete empty reading",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, fleet, connection } = yield* setUp(["orchard/tree"]);
      yield* open;
      yield* settled(1);

      for (const number of [3, 4]) {
        repositories.set("orchard/tree", {
          open: [{ number, branch: "new", review: true }],
          checkError: number === 3 ? "commit" : "rollup",
        });
        yield* TestClock.adjust("2 minutes");
        const latest = yield* settled(number - 1);

        const page = pullRequestPage(
          fleet,
          { filter: "personal", page: 0, query: "", repositories: null, machine: null },
          { user, id: "gardener-id", login: "gardener", sole: false },
          yield* SubscriptionRef.get(connection),
          latest,
          yield* DateTime.now,
          { demo: false },
        );

        assert.deepEqual(
          page.rows.map((row) => [row.number, row.section, row.checks]),
          [[number, "review", null]],
        );
        assert.equal(page.partial, 1);
      }
    }),
  ),
);

test(
  "rejecting a former user's token cannot transfer their account through a legacy token",
  testEffect(() =>
    Effect.gen(function* () {
      const { fleet, open, settled, tokenOwners, connection } = yield* setUp(
        ["orchard/pump", "meadow/gate"],
        [
          connected("orchard"),
          {
            ...connected("meadow"),
            verified: {
              user: UserId.make("45c6a138-eee9-4322-a4bd-b2ca28531179"),
              id: "gardener-id",
            },
          },
        ],
      );

      tokenOwners.delete("github_pat_meadow");
      yield* open;
      const readings = yield* settled(2);

      const page = pullRequestPage(
        fleet,
        { filter: "personal", page: 0, machine: null, query: "", repositories: null },
        { user, id: null, login: null, sole: true },
        yield* SubscriptionRef.get(connection),
        readings,
        yield* DateTime.now,
        { demo: false },
      );

      assert.equal(page.identified, false);
    }),
  ),
);

test(
  "a denied PR list still reports the rename and a permissions problem, with or without cached pulls",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, answerReadsWith, connection, repositories, numbers } = yield* setUp([
        "orchard/tree",
        "orchard/pump",
      ]);

      repositories.set("orchard/tree", { open: [{ number: 1, branch: "change" }] });
      repositories.delete("orchard/pump");
      yield* open;
      yield* settled(1);
      answerReadsWith((paths) =>
        Response.json({
          data: Object.fromEntries(
            paths.map((path, i) => [
              `repository${i}`,
              { nameWithOwner: path + "-new", pullRequests: null },
            ]),
          ),
          errors: [{ type: "FORBIDDEN", path: ["repository0", "pullRequests"] }],
        }),
      );
      yield* TestClock.adjust("2 minutes");
      const latest = yield* settled(2);
      const saved = yield* SubscriptionRef.get(connection);
      assert(saved);
      const status = githubStatus(saved, latest);
      assert.deepEqual(status.owners[0]?.unreadable, ["orchard/pump", "orchard/tree"]);
      assert.deepEqual(
        status.moves.toSorted((a, b) => a.path.localeCompare(b.path)).map((move) => move.renamedTo),
        ["orchard/pump-new", "orchard/tree-new"],
      );
      assert.deepEqual(yield* numbers("orchard/tree"), [1]);
    }),
  ),
);

test(
  "a batch access denial keeps the last known pulls and their original reading time",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, answerReadsWith, reading, repositories } = yield* setUp([
        "orchard/pump",
      ]);

      repositories.set("orchard/pump", { open: [{ number: 2, branch: "valve" }] });
      yield* open;
      const { checkedAt } = yield* settled(1);
      const previous = yield* reading("orchard/pump");
      answerReadsWith(() => new Response("", { status: 403 }));
      yield* TestClock.adjust("2 minutes");
      const failed = yield* settled(2);
      assert.deepEqual(failed.checkedAt, checkedAt);
      assert.deepEqual(yield* reading("orchard/pump"), previous);
    }),
  ),
);

test(
  "sorting ranks all pull requests before grouping and cutting pages",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, fleet, settled, connection } = yield* setUp([
        "orchard/tree",
        "orchard/leaf",
      ]);

      repositories.set("orchard/tree", {
        open: Array.from({ length: 51 }, (_, i) => ({
          number: i + 1,
          branch: "tree",
          updatedAt: DateTime.formatIso(DateTime.makeUnsafe(100000 - i * 1000)),
        })),
      });
      repositories.set("orchard/leaf", {
        open: [
          { number: 52, branch: "leaf", updatedAt: DateTime.formatIso(DateTime.makeUnsafe(99500)) },
        ],
      });
      yield* open;
      const latest = yield* settled(2);
      const settings = yield* SubscriptionRef.get(connection);
      const now = yield* DateTime.now;

      const numbers = (page: number, groupByRepo: boolean, descending = true) =>
        pullRequestPage(
          fleet,
          {
            query: "",
            filter: "all",
            machine: null,
            repositories: null,
            page,
            groupByRepo,
            ...(!descending && { sort: { by: "updated" as const, descending } }),
          },
          null,
          settings,
          latest,
          now,
          { demo: false },
        ).rows.map((row) => row.number);

      assert.deepEqual(numbers(0, false).slice(0, 3), [1, 52, 2]);
      assert.deepEqual(numbers(1, false), [50, 51]);
      assert.deepEqual(numbers(1, true), [51, 52]);
      assert.deepEqual(numbers(1, false, false), [52, 1]);
    }),
  ),
);

test(
  "private pull requests use one conditional Actions reading only when GitHub withheld checks",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page, workflowRequests, workflows, owners } =
        yield* setUp(["orchard/tree", "orchard/pond", "orchard/public"]);

      const pull = { number: 1, branch: "new", sha: "first" };
      repositories.set("orchard/tree", {
        id: "tree",
        checkError: "rollup",
        open: [pull, { number: 2, branch: "other" }],
      });
      repositories.set("orchard/pond", { id: "pond", open: [{ ...pull, checks: null }] });
      repositories.set("orchard/public", { private: false, checkError: "commit", open: [pull] });

      const url =
        "https://api.github.com/repos/orchard/tree/actions/runs?per_page=100&head_sha=first";

      const run = {
        event: "pull_request",
        head_sha: "first",
        workflow_id: 2,
        run_number: 4,
        run_attempt: 1,
        status: "completed",
        conclusion: "success",
      };

      workflows.push(
        Response.json({ total_count: 1, workflow_runs: [run] }, { headers: { etag: '"one"' } }),
      );
      yield* open;
      yield* settled(1);

      const tree = page.pipe(
        Effect.map(({ rows }) =>
          rows.find((row) => row.label === "orchard/tree" && row.number === 1),
        ),
      );

      const pond = (yield* page).rows.find((row) => row.label === "orchard/pond");
      assert(pond);
      assert.equal(pond.actions, undefined);
      assert.equal(pond.checks, null);
      assert.deepEqual(workflowRequests, [{ url, etag: null }]);
      assert.match(yield* tree, { checks: null, actions: "passed", status: "approved" });
      workflows.push(new Response(null, { status: 304 }));
      yield* TestClock.adjust("2 minutes");
      yield* settled(2);
      assert.deepEqual(workflowRequests.at(-1), { url, etag: '"one"' });
      assert.match(yield* tree, { actions: "passed" });
      repositories.set("orchard/tree", {
        id: "tree",
        checkError: "commit",
        open: [{ ...pull, sha: "next" }],
      });
      workflows.push(Response.json({ total_count: 0, workflow_runs: [] }));
      yield* TestClock.adjust("2 minutes");
      yield* settled(3);
      assert.deepEqual(workflowRequests.at(-1), { url: url.replace("first", "next"), etag: null });
      assert.match(yield* tree, { actions: "none" });
      workflows.push(
        Response.json(
          { message: "Resource not accessible by personal access token" },
          { status: 403 },
        ),
      );
      yield* TestClock.adjust("2 minutes");
      yield* settled(4);
      assert.match(yield* tree, { actions: "needs-access" });
      assert.equal((yield* owners)[0]?.token?.needsActions, true);
      workflows.push(new Response(null, { status: 404 }));
      yield* TestClock.adjust("2 minutes");
      yield* settled(5);
      assert.match(yield* tree, { actions: "unavailable" });
      assert.equal((yield* owners)[0]?.token?.needsActions, undefined);
      repositories.set("orchard/tree", { id: "tree", open: [pull] });
      yield* TestClock.adjust("2 minutes");
      yield* settled(6);
      assert.equal(workflowRequests.length, 5);
      assert.match(yield* tree, { checks: "SUCCESS", status: "ready" });
      assert.equal((yield* tree)?.actions, undefined);
    }),
  ),
);

test(
  "a replacement repository cannot reuse workflow results cached for the old repository",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page, workflowRequests, workflows } = yield* setUp([
        "orchard/tree",
      ]);

      const openPulls = [{ number: 1, branch: "new" }];

      repositories.set("orchard/tree", { id: "one", checkError: "rollup", open: openPulls });
      workflows.push(
        Response.json({ total_count: 0, workflow_runs: [] }, { headers: { etag: '"old"' } }),
      );
      yield* open;
      yield* settled(1);
      assert.equal((yield* page).rows[0]?.actions, "none");

      repositories.set("orchard/tree", { id: "two", checkError: "rollup", open: openPulls });
      workflows.push(new Response(null, { status: 304 }));
      yield* TestClock.adjust("2 minutes");
      yield* settled(2);
      assert.equal(workflowRequests.length, 2);
      assert.equal(workflowRequests[1]?.etag, null);
      assert.equal((yield* page).rows[0]?.actions, "unavailable");
    }),
  ),
);

test(
  "a workflow rate limit keeps fresh pull requests and stops further reads without asking for access",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page, workflowRequests, workflows } = yield* setUp(
        ["orchard/tree", "orchard/pond"],
        [connected("gardener", "github_pat_orchard")],
      );

      for (const path of ["orchard/tree", "orchard/pond"]) {
        repositories.set(path, {
          id: path,
          checkError: "rollup",
          open: [{ number: 1, branch: "new" }],
        });
      }

      workflows.push(new Response(null, { status: 403, headers: { "retry-after": "600" } }));
      yield* open;
      const { failure } = yield* settled(1);
      assert.equal(failure?.reason, "RateLimited");
      const latest = yield* page;
      assert.equal(latest.limited, true);
      assert.deepEqual(
        latest.rows.map((row) => row.actions),
        ["unavailable", "unavailable"],
      );
      yield* TestClock.adjust("9 minutes");
      assert.equal(workflowRequests.length, 1);
    }),
  ),
);

test(
  "stalled Actions requests share one timeout and each repo gets a turn",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = ["orchard/apple", "orchard/seed", "orchard/grove"];

      const { open, repositories, page, workflowRequests, workflows } = yield* setUp([
        "orchard/apricot",
        ...paths,
      ]);

      for (const path of paths) {
        repositories.set(path, {
          id: path,
          checkError: "rollup",
          open: [{ number: 1, branch: "first" }],
        });
        workflows.push(() => new Promise<Response>(() => {}));
      }

      repositories.set("orchard/apricot", {
        id: "orchard/apple",
        canonical: "orchard/apple",
        checkError: "rollup",
        open: [{ number: 1, branch: "first" }],
      });
      yield* open;
      yield* TestClock.adjust("21 seconds");
      assert.equal(workflowRequests.length, 1);
      assert.deepEqual(
        (yield* page).rows.map((row) => row.actions),
        ["unavailable", "unavailable", "unavailable"],
      );

      yield* TestClock.adjust("140 seconds");
      yield* TestClock.adjust("140 seconds");
      assert.equal(workflowRequests.length, 3);
      assert.equal(new Set(workflowRequests.map(({ url }) => url)).size, 3);
    }),
  ),
);

test(
  "a failed workflow read leaves other repos visible and aliases share a single request",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page, workflowRequests, workflows } = yield* setUp([
        "orchard/api",
        "orchard/tree",
        "orchard/grove",
      ]);

      const tree = {
        id: "grove",
        canonical: "orchard/grove",
        checkError: "rollup",
        open: [{ number: 1, branch: "first" }],
      } as const;

      repositories.set("orchard/api", { id: "api", checkError: "commit", open: tree.open });
      repositories.set("orchard/tree", tree);
      repositories.set("orchard/grove", tree);
      workflows.push(
        new Response(null, { status: 500 }),
        Response.json({ total_count: 0, workflow_runs: [] }),
      );
      yield* open;
      yield* settled(1);
      assert.equal(workflowRequests.length, 2);
      assert.deepEqual(
        Object.fromEntries((yield* page).rows.map((row) => [row.label, row.actions])),
        {
          "orchard/api": "unavailable",
          "orchard/grove": "none",
        },
      );
    }),
  ),
);

test(
  "each head has its own workflow result and ETag even when older runs fill many pages",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page, workflowRequests, workflows } = yield* setUp([
        "orchard/tree",
      ]);

      repositories.set("orchard/tree", {
        id: "tree",
        checkError: "all",
        open: ["red", "green", "empty", "green"].map((sha, index) => ({
          number: index + 1,
          branch: `branch-${index}`,
          sha,
        })),
      });

      const runs = Array.from({ length: 160 }, (_, index) => ({
        event: "push",
        workflow_id: 5,
        run_number: 160 - index,
        run_attempt: 1,
        status: "completed",
        head_sha: index === 0 ? "red" : index === 1 ? "green" : "older",
        conclusion: index === 0 ? "failure" : "success",
      }));

      const answer = (request: Request) => {
        const sha = new URL(request.url).searchParams.get("head_sha");
        const matches = sha ? runs.filter((run) => run.head_sha === sha) : runs;

        return Response.json(
          { total_count: matches.length, workflow_runs: matches.slice(0, 100) },
          { headers: { etag: `"${sha ?? "all"}"` } },
        );
      };

      workflows.push(answer, answer, answer);
      yield* open;
      yield* settled(1);

      const results = page.pipe(
        Effect.map(({ rows }) => rows.map((row) => [row.number, row.actions, row.status])),
      );

      const expected = [
        [4, "passed", "approved"],
        [3, "none", "approved"],
        [2, "passed", "approved"],
        [1, "failed", "approved"],
      ];

      assert.deepEqual<unknown>(yield* results, expected);
      assert.equal(workflowRequests.length, 3);

      workflows.push(...Array.from({ length: 3 }, () => new Response(null, { status: 304 })));
      yield* TestClock.adjust("2 minutes");
      yield* settled(2);

      assert.deepEqual<unknown>(yield* results, expected);
      assert.equal(workflowRequests.length, 6);

      for (const { url, etag } of workflowRequests.slice(3)) {
        const sha = new URL(url).searchParams.get("head_sha");
        assert(sha);
        assert.equal(etag, '"' + sha + '"');
      }
    }),
  ),
);

test(
  "disabled Actions and a moved head don't ask for access or borrow results from another commit",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, settled, repositories, page, workflowRequests, workflows } = yield* setUp([
        "orchard/tree",
      ]);

      const pull = { number: 1, branch: "new", sha: "first" };
      repositories.set("orchard/tree", { id: "tree", open: [{ ...pull, checksSha: "previous" }] });
      yield* open;
      yield* settled(1);
      assert.equal(workflowRequests.length, 0);
      assert.match((yield* page).rows[0], { actions: "unavailable", status: "approved" });

      repositories.set("orchard/tree", { id: "tree", checkError: "rollup", open: [pull] });
      workflows.push(
        Response.json({ message: "Actions are disabled for this repository." }, { status: 403 }),
      );
      yield* TestClock.adjust("2 minutes");
      yield* settled(2);
      assert.match((yield* page).rows[0], { actions: "unavailable", status: "approved" });

      const moved = {
        head_sha: "second",
        event: "push",
        workflow_id: 42,
        run_number: 1,
        run_attempt: 1,
        status: "completed",
        conclusion: "success",
      };

      const runs = () => Response.json({ total_count: 1, workflow_runs: [moved] });
      workflows.push(() => {
        repositories.set("orchard/tree", {
          id: "tree",
          checkError: "rollup",
          open: [{ ...pull, sha: "second" }],
        });

        return runs();
      }, runs());
      yield* TestClock.adjust("2 minutes");
      yield* settled(3);
      assert.match((yield* page).rows[0], { actions: "unavailable", status: "approved" });
      yield* TestClock.adjust("2 minutes");
      yield* settled(4);
      assert.match((yield* page).rows[0], { actions: "passed", status: "approved" });
    }),
  ),
);

const privateHeads = (count: number) => ({
  id: "tree",
  checkError: "all" as const,
  open: Array.from({ length: count }, (_, index) => ({
    number: index + 1,
    branch: `branch-${index}`,
    sha: `head-${index}`,
  })),
});

const noRuns = () => Response.json({ total_count: 0, workflow_runs: [] });

test(
  "a busy repo can finish its first Actions read within the budget with bounded concurrency",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, workflows, page, workflowRequests } = yield* setUp([
        "orchard/tree",
      ]);

      const repo = privateHeads(24);
      const run = Effect.runPromiseWith(yield* Effect.context());
      let active = 0;
      let peak = 0;

      repositories.set("orchard/tree", repo);

      const answer = async () => {
        active++;
        peak = Math.max(peak, active);
        await run(Effect.sleep("1 second"));
        active--;

        return noRuns();
      };

      workflows.push(...repo.open.map(() => answer));

      yield* open;
      yield* TestClock.adjust("10 seconds");
      assert.equal(workflowRequests.length, repo.open.length);
      assert.equal(peak, 3);
      assert.equal(
        (yield* page).rows.filter((row) => row.actions === "none").length,
        repo.open.length,
      );
    }),
  ),
);

test(
  "a timeout preserves finished results and starts with the skipped heads next time",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, workflows, page, workflowRequests } = yield* setUp([
        "orchard/tree",
      ]);

      const repo = privateHeads(8);
      const stall = () => new Promise<Response>(() => {});

      repositories.set("orchard/tree", repo);
      workflows.push(noRuns, stall, stall, stall);
      yield* open;
      yield* TestClock.adjust("21 seconds");
      assert.equal(workflowRequests.length, 4);
      const first = new Set(workflowRequests.map(({ url }) => url));
      assert.equal((yield* page).rows.filter((row) => row.actions === "none").length, 1);
      assert.equal((yield* page).rows.filter((row) => row.actions === "unavailable").length, 7);

      workflows.push(...repo.open.map(() => noRuns));
      yield* TestClock.adjust("2 minutes");
      assert.equal(workflowRequests.length, 12);
      assert(workflowRequests.slice(4, 8).every(({ url }) => !first.has(url)));
      assert.equal((yield* page).rows.filter((row) => row.actions === "none").length, 8);
    }),
  ),
);

test(
  "a slow owner cannot take every Actions pass from the other owners",
  testEffect(() =>
    Effect.gen(function* () {
      const owners = ["orchard", "meadow", "gardener"];
      const paths = owners.map((owner) => owner + "/tree");

      const { open, repositories, workflows, workflowRequests } = yield* setUp(
        paths,
        owners.map((owner) => connected(owner)),
      );

      for (const path of paths) {
        repositories.set(path, { ...privateHeads(1), id: path });
        workflows.push(() => new Promise<Response>(() => {}));
      }

      yield* open;
      yield* TestClock.adjust("301 seconds");
      assert.equal(workflowRequests.length, 3);
      assert.equal(new Set(workflowRequests.map(({ url }) => url)).size, 3);
    }),
  ),
);

test(
  "a permission denial covers every head of the repo and leaves other repos readable",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, workflows, page, workflowRequests, settled } = yield* setUp([
        "orchard/api",
        "orchard/tree",
      ]);

      repositories.set("orchard/api", { ...privateHeads(5), id: "api" });
      repositories.set("orchard/tree", privateHeads(1));
      workflows.push(
        Response.json(
          { message: "Resource not accessible by personal access token" },
          { status: 403 },
        ),
        noRuns,
      );
      yield* open;
      yield* settled(1);
      assert.equal(workflowRequests.length, 2);
      const rows = (yield* page).rows;
      assert.equal(rows.filter((row) => row.actions === "needs-access").length, 5);
      assert.equal(rows.find((row) => row.label === "orchard/tree")?.actions, "none");
    }),
  ),
);

test(
  "a rejected token stops that token's workflow reads and a rate warning stops the pass",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, workflows, page, workflowRequests, settled } = yield* setUp(
        ["orchard/api", "orchard/tree", "meadow/hive", "gardener/shed"],
        [connected("orchard"), connected("meadow"), connected("gardener")],
      );

      for (const [path] of repositories) {
        repositories.set(path, { ...privateHeads(4), id: path });
      }

      workflows.push(
        new Response(null, { status: 401 }),
        new Response(null, {
          status: 200,
          headers: { "x-ratelimit-remaining": "1", "x-ratelimit-limit": "5000" },
        }),
      );
      yield* open;
      yield* settled(2);
      assert.equal(workflowRequests.length, 2);
      assert(workflowRequests[1]?.url.includes("/meadow/"));
      assert.equal((yield* page).limited, true);
    }),
  ),
);

test(
  "heads interrupted on a slow refresh retain their ETags and get a result next time",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, workflows, page, workflowRequests, settled } = yield* setUp([
        "orchard/tree",
      ]);

      const repo = privateHeads(7);
      const run = Effect.runPromiseWith(yield* Effect.context());

      const cached = () =>
        Response.json({ total_count: 0, workflow_runs: [] }, { headers: { etag: '"saved"' } });

      const slow = async () => {
        await run(Effect.sleep("8 seconds"));

        return new Response(null, { status: 304 });
      };

      repositories.set("orchard/tree", repo);
      workflows.push(...repo.open.map(() => cached));
      yield* open;
      yield* settled(1);

      workflows.push(...repo.open.map(() => slow));
      yield* TestClock.adjust("141 seconds");

      const interrupted = (yield* page).rows
        .filter((row) => row.actions === "unavailable")
        .map((row) => row.number);

      assert.equal(interrupted.length, 3);

      workflows.push(...repo.open.map(() => slow));
      yield* TestClock.adjust("140 seconds");
      const resumed = (yield* page).rows.filter((row) => interrupted.includes(row.number));
      assert.deepEqual(
        resumed.map((row) => row.actions),
        ["none", "none", "none"],
      );
      assert(workflowRequests.slice(repo.open.length).every(({ etag }) => etag === '"saved"'));
    }),
  ),
);

test(
  "a stalled head doesn't keep taking the first request even after skipped passes",
  testEffect(() =>
    Effect.gen(function* () {
      const paths = ["orchard/tree", "orchard/seed"];
      const { open, repositories, workflows, page, workflowRequests } = yield* setUp(paths);

      const answer = (request: Request) =>
        new URL(request.url).searchParams.get("head_sha") === "head-0"
          ? new Promise<Response>(() => {})
          : noRuns();

      for (const path of paths) {
        repositories.set(path, { ...privateHeads(4), id: path });
      }

      workflows.push(...Array.from({ length: 18 }, () => answer));
      yield* open;
      yield* TestClock.adjust("301 seconds");
      assert.equal((yield* page).rows.filter((row) => row.actions === "none").length, 3);
      yield* TestClock.adjust("280 seconds");
      assert.equal((yield* page).rows.filter((row) => row.actions === "none").length, 3);
      assert.equal(workflowRequests.length, 14);
    }),
  ),
);

test(
  "a slow repo finishes every head even when each pass skips some and interrupts others",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, repositories, workflows, page } = yield* setUp(["orchard/tree"]);
      const repo = privateHeads(11);
      const run = Effect.runPromiseWith(yield* Effect.context());

      const slow = async () => {
        await run(Effect.sleep("8 seconds"));

        return noRuns();
      };

      repositories.set("orchard/tree", repo);
      workflows.push(...Array.from({ length: 22 }, () => slow));
      yield* open;
      yield* TestClock.adjust("21 seconds");
      const seen = new Set<number>();

      for (const pass of [1, 2, 3]) {
        if (pass > 1) {
          yield* TestClock.adjust("140 seconds");
        }

        for (const row of (yield* page).rows) {
          if (row.actions === "none") {
            seen.add(row.number);
          }
        }
      }

      assert.equal(seen.size, repo.open.length);
    }),
  ),
);
