import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import {
  GithubJobs,
  keepReadingGithubJobs,
  runningJobs,
  visibleJobReadings,
} from "./githubJobs.ts";
import { GithubReadings } from "./githubReadings.ts";
import { GithubStore, type GithubSettings } from "./githubStore.ts";
import { testGithub } from "./testGithub.ts";

const settings: GithubSettings = {
  connections: [
    { owner: GithubOwner.make("orchard"), login: "gardener", token: "github_pat_garden" },
  ],
  ignored: [],
};

const start = "2026-12-26T00:00:00Z";

const job = {
  id: 23,
  name: "Smoke test",
  started_at: start,
  status: "in_progress",
  runner_name: "garden",
  runner_group_name: "GitHub Actions",
  labels: ["ubuntu-latest"],
};

const setUp = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(start));
  const connection = yield* SubscriptionRef.make<GithubSettings | null>(settings);
  const readings = yield* GithubJobs;
  const limits = yield* GithubReadings;
  const { watchers } = yield* DashboardPresence;
  const calls: Array<string> = [];

  const replies = {
    pushed: true,
    finished: false,
    denied: false,
    nearLimit: false,
    count: 1,
    secondary: false,
    privateRepo: true,
  };

  const { fetch } = testGithub(
    new Map([["github_pat_garden", "orchard"]]),
    new Map(),
    (request, after) => {
      const url = new URL(request.url);

      if (url.pathname === "/graphql") {
        const next = after === "next";
        calls.push(next ? "next" : "newest");

        const nodes = next
          ? [{ name: "pond", pushedAt: null }]
          : [
              { name: "api", pushedAt: replies.pushed ? start : null },
              { name: "docs", pushedAt: null },
            ];

        return Response.json({
          data: {
            repositoryOwner: {
              repositories: {
                nodes,
                pageInfo: { hasNextPage: !next, endCursor: next ? null : "next" },
              },
            },
          },
        });
      }

      const label = request.headers.get("if-none-match");
      const jobs = url.pathname.endsWith("/jobs");
      const repo = url.pathname.split("/")[3];
      calls.push(`${repo}:${jobs ? "jobs" : "runs"}:${label ?? "new"}`);

      if (replies.secondary) {
        return Response.json(
          { message: "You have exceeded a secondary rate limit." },
          { status: 403 },
        );
      }

      if (replies.denied) {
        return new Response(null, { status: 403 });
      }

      if (replies.nearLimit) {
        return Response.json(
          { workflow_runs: [] },
          { headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "100" } },
        );
      }

      if (repo !== "api" || replies.finished) {
        return Response.json({ workflow_runs: [] });
      }

      if (label && (jobs || replies.privateRepo)) {
        return new Response(null, { status: 304 });
      }

      if (jobs) {
        const page = Number(url.searchParams.get("page"));

        return Response.json(
          { jobs: [{ ...job, id: job.id + page }], total_count: replies.count },
          { headers: { etag: "jobs" } },
        );
      }

      return Response.json(
        {
          workflow_runs: [
            {
              id: 1,
              name: "CI",
              head_branch: "main",
              repository: { private: replies.privateRepo },
            },
          ],
        },
        { headers: { etag: "runs" } },
      );
    },
  );

  yield* keepReadingGithubJobs.pipe(
    Effect.provide(Layer.mock(GithubStore, { connection })),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.forkScoped,
  );

  const current = SubscriptionRef.get(readings).pipe(
    Effect.flatMap((latest) => runningJobs(settings, latest, [])),
  );

  return { watchers, calls, replies, limits, readings, current };
});

const services = Layer.mergeAll(GithubJobs.layer, GithubReadings.layer, DashboardPresence.layer);

test(
  "visible dashboards follow active jobs with ETags and rotate quiet repositories across pages",
  testEffect(() =>
    Effect.gen(function* () {
      const { watchers, calls, replies, readings, current } = yield* setUp;
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(calls, []);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(calls, ["newest", "api:runs:new", "api:jobs:new", "docs:runs:new"]);
      assert.match((yield* current)[0], {
        job: "Smoke test",
        repository: "orchard/api",
        branch: "main",
        price: 0.006,
      });
      replies.pushed = false;
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(calls.slice(4), [
        "newest",
        "next",
        "api:runs:runs",
        "api:jobs:jobs",
        "pond:runs:new",
      ]);
      const latest = yield* SubscriptionRef.get(readings);
      assert.equal((yield* runningJobs({ ...settings, connections: [] }, latest, [])).length, 0);
      assert.equal(
        (yield* runningJobs(settings, latest, [
          { runner: { _tag: "BuiltIn", name: "Linux x64" }, price: 0.02 },
        ]))[0]?.price,
        0.02,
      );
      replies.finished = true;
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* current, []);
      assert.equal(calls.filter((call) => call.includes(":jobs:")).length, 2);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "missing Actions permission stays silent and both rate limit signals stop further calls",
  testEffect(() =>
    Effect.gen(function* () {
      const { watchers, calls, replies, limits, readings, current } = yield* setUp;
      replies.denied = true;
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.equal((yield* SubscriptionRef.get(readings)).failure, null);
      assert.deepEqual(yield* current, []);
      assert.equal(calls.length, 3);
      yield* SubscriptionRef.update(limits, (previous) => ({ ...previous, nearLimit: true }));
      yield* TestClock.adjust("1 minute");
      assert.equal(calls.length, 3);
      yield* SubscriptionRef.update(limits, (previous) => ({ ...previous, nearLimit: false }));
      replies.denied = false;
      replies.nearLimit = true;
      yield* TestClock.adjust("1 minute");
      assert.equal(calls.length, 5);
      assert.equal((yield* SubscriptionRef.get(readings)).failure?.reason, "RateLimited");
      yield* TestClock.adjust("4 minutes");
      assert.equal(calls.length, 5);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "large matrices get a bounded number of job pages",
  testEffect(() =>
    Effect.gen(function* () {
      const { watchers, replies, calls, current } = yield* setUp;
      replies.count = 500;
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(
        (yield* current).map(({ id }) => id),
        [24, 25, 26],
      );
      assert.equal(calls.filter((call) => call.includes(":jobs:")).length, 3);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "resuming after a long pause hides old jobs until rechecked and uses the current run's visibility",
  testEffect(() =>
    Effect.gen(function* () {
      const { watchers, replies, readings } = yield* setUp;
      const prices = yield* Queue.unbounded<number | null>();
      yield* visibleJobReadings(readings, watchers).pipe(
        Stream.mapEffect((latest) => runningJobs(settings, latest, [])),
        Stream.map((jobs) => jobs[0]?.price ?? null),
        Stream.changes,
        Stream.runForEach((price) => Queue.offer(prices, price)),
        Effect.forkScoped,
      );
      assert.equal(yield* Queue.take(prices), null);
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Queue.take(prices), 0.006);
      yield* SubscriptionRef.set(watchers, 0);
      yield* TestClock.adjust("12 hours");
      assert.equal(yield* Queue.take(prices), null);
      replies.pushed = false;
      replies.privateRepo = false;
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Queue.take(prices), 0);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a secondary limit without a retry header stops the current pass",
  testEffect(() =>
    Effect.gen(function* () {
      const { watchers, calls, replies, readings } = yield* setUp;
      replies.secondary = true;
      yield* SubscriptionRef.set(watchers, 1);
      yield* TestClock.adjust("2 minutes");
      assert.equal((yield* SubscriptionRef.get(readings)).failure?.reason, "RateLimited");
      assert.deepEqual(calls, ["newest", "api:runs:new"]);
    }).pipe(Effect.provide(services)),
  ),
);
