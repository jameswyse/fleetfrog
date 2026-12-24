import { Effect, Option, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { fleetsFrom } from "@fleetfrog/protocol/domain/fleetChange";
import { testCheckout } from "@fleetfrog/protocol/domain/testFleet";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { testGithub } from "./testGithub.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";

const token = "github_pat_seed";

const github = () =>
  testGithub(
    token,
    new Map([
      ["orchard/pump", { open: [{ number: 2, branch: "valve" }] }],
      ["orchard/cellar", { open: [{ number: 7, branch: "secret-door" }] }],
    ]),
  );

type Placement = Checkout["placement"];

const archived: Placement = { _tag: "Archive", originalPath: null, archivedAt: null };

const checkoutOf = (path: string, placement: Placement) => ({
  ...testCheckout(`/work/${path}`, { _tag: "Remote", host: "github.com", path }),
  placement,
});

const setUp = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { checkouts, dashboard, feed, machineId, signIn } = hub;

  const report = (pump: Placement) =>
    checkouts
      .replace({
        machineId,
        checkouts: [checkoutOf("orchard/pump", pump), checkoutOf("orchard/cellar", archived)],
      })
      .pipe(Effect.andThen(feed.invalidate));

  yield* report({ _tag: "Repositories" });
  yield* Effect.forkScoped(hub.keepReadingGithub);

  const admin = { cookie: yield* signIn("owner") };
  const user = { cookie: yield* signIn("visitor", "user") };

  yield* Effect.forkScoped(Stream.runDrain(dashboard.StayPresent(undefined, { headers: user })));

  const fleetOf = (headers: { readonly cookie: string }) =>
    dashboard.WatchFleet(undefined, { headers }).pipe(fleetsFrom);

  return { ...hub, admin, user, fleetOf, report };
});

test(
  "everyone sees the pull requests of the repositories they can see, and nobody gets the token back",
  liveEffect(() => {
    const { fetch, requests } = github();

    return Effect.gen(function* () {
      const { admin, user, dashboard, fleetOf, report, sql } = yield* setUp;
      yield* dashboard.ConnectGithub({ token }, { headers: admin });

      for (const headers of [user, admin]) {
        const readings = yield* fleetOf(headers).pipe(
          Stream.map(({ repositories }) => repositories.flatMap(({ github: read }) => read ?? [])),
          Stream.filter((read) => read.length > 0),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        assert.deepEqual<unknown>(
          readings.map(({ key, pullRequests }) => [key, pullRequests.map(({ number }) => number)]),
          [["remote:github.com/orchard/pump", [2]]],
        );
      }

      assert(requests.every(({ asked }) => !asked.includes("orchard/cellar")));

      yield* dashboard.WatchFleet(undefined, { headers: user }).pipe(
        Stream.tap(({ changedPullRequests }) =>
          changedPullRequests.length > 0 ? report(archived) : Effect.void,
        ),
        Stream.filter(({ removedPullRequests }) => removedPullRequests.length > 0),
        Stream.runHead,
      );

      const status = yield* dashboard
        .WatchGithub(undefined, { headers: admin })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(status?.login, "gardener");
      assert(!JSON.stringify(status).includes(token));

      yield* dashboard.DisconnectGithub(undefined, { headers: admin });

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [{ _tag: "GithubConnected", login: "gardener" }, { _tag: "GithubDisconnected" }],
      );
      assert(!JSON.stringify(entries).includes(token));
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a token GitHub refuses isn't saved, and only an admin can see or change the connection",
  liveEffect(() => {
    const { fetch } = github();

    return Effect.gen(function* () {
      const { admin, user, dashboard } = yield* setUp;

      const refused = yield* dashboard
        .ConnectGithub({ token: "github_pat_weed" }, { headers: admin })
        .pipe(Effect.flip);

      assert.equal(refused._tag, "GithubRejected");
      assert(!String(refused).includes("github_pat_weed"));

      const status = yield* dashboard
        .WatchGithub(undefined, { headers: admin })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(status, null);

      for (const attempt of [
        dashboard.ConnectGithub({ token }, { headers: user }),
        dashboard.DisconnectGithub(undefined, { headers: user }),
        Stream.runHead(dashboard.WatchGithub(undefined, { headers: user })),
      ]) {
        assert.equal((yield* Effect.flip(attempt))._tag, "Forbidden");
      }
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "only admins are told that GitHub stopped accepting the token",
  liveEffect(() => {
    const { answerReadsWith, fetch } = github();
    answerReadsWith(() => Response.json({ message: "Bad credentials" }, { status: 401 }));

    return Effect.gen(function* () {
      const { admin, user, dashboard, fleetOf } = yield* setUp;
      yield* dashboard.ConnectGithub({ token }, { headers: admin });

      yield* fleetOf(admin).pipe(
        Stream.filter(({ githubTokenRejected }) => githubTokenRejected),
        Stream.runHead,
      );

      const seen = yield* fleetOf(user).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.equal(seen.githubTokenRejected, false);
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);
