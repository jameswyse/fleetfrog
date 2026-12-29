import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { DateTime, Effect, Option, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { PullRequestPage } from "@fleetfrog/protocol/dashboard/pullRequests";
import { summariseCheckout } from "@fleetfrog/protocol/domain/checkoutSummary";
import { fleetsFrom } from "@fleetfrog/protocol/domain/fleetChange";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { testCheckout } from "@fleetfrog/protocol/domain/testFleet";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { execute, installationWithMachine } from "../client/testInstallation.ts";
import { connect as connectMcp, reply } from "../client/testMcpClient.ts";
import { testGithub } from "./testGithub.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";

const token = "github_pat_seed";

const github = () =>
  testGithub(
    new Map([
      [token, "orchard"],
      ["github_pat_bee", "meadow"],
    ]),
    new Map([
      ["orchard/pump", { open: [{ number: 2, branch: "valve" }] }],
      ["orchard/cellar", { open: [{ number: 7, branch: "secret-door" }] }],
    ]),
  );

type Placement = Checkout["placement"];

const archived: Placement = { _tag: "Archive", originalPath: null, archivedAt: null };

const none = { items: [], total: 0 };

const checkoutOf = (path: string, placement: Placement): Checkout => ({
  ...testCheckout(`/work/${path}`, { _tag: "Remote", host: "github.com", path }),
  placement,
  status: {
    _tag: "Read",
    git: {
      head: { _tag: "Branch", name: "mine", upstream: null },
      operation: null,
      lastCommit: null,
      changed: none,
      untracked: none,
      stashes: none,
      branches: none,
      defaultBranch: "main",
      deletedBranches: none,
      droppedStashes: none,
      worktrees: [],
      lastFetchedAt: null,
    },
  },
});

function newerOnGithub(path: string, checkedAt: DateTime.Utc): Checkout {
  const empty = { items: [], total: 0 };

  return {
    ...checkoutOf(path, { _tag: "Repositories" }),
    status: {
      _tag: "Read",
      git: {
        head: {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 0, behind: 0, gone: false },
        },
        operation: null,
        lastCommit: null,
        changed: empty,
        untracked: empty,
        stashes: empty,
        branches: empty,
        defaultBranch: null,
        deletedBranches: empty,
        droppedStashes: empty,
        worktrees: [],
        lastFetchedAt: null,
      },
    },
    github: {
      defaultBranch: "main",
      remoteSha: "new-tip",
      trackingSha: "previous-tip",
      checkedAt,
      pullRequests: [],
      mergedPullRequests: [],
    },
  };
}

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
      yield* dashboard.ConnectGithub({ owner: null, token }, { headers: admin });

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

      const orchard = GithubOwner.make("orchard");
      const meadow = GithubOwner.make("meadow");

      yield* dashboard.ConnectGithub(
        { owner: meadow, token: "github_pat_bee" },
        { headers: admin },
      );

      const connected = dashboard.WatchGithub(undefined, { headers: admin }).pipe(
        Stream.map((status) => {
          assert(!JSON.stringify(status).includes("github_pat"));

          return status?.owners.flatMap(({ owner, token: saved }) => (saved ? [owner] : [])) ?? [];
        }),
      );

      yield* connected.pipe(
        Stream.filter((owners) => owners.join() === "meadow,orchard"),
        Stream.runHead,
      );

      const repeated = yield* dashboard
        .ConnectGithub({ owner: GithubOwner.make("hill"), token }, { headers: admin })
        .pipe(Effect.flip);

      assert(repeated._tag === "GithubRejected" && repeated.message.includes("orchard"));

      yield* dashboard.DisconnectGithub({ owner: orchard }, { headers: admin });
      assert.deepEqual<unknown>(yield* Stream.runHead(connected), Option.some(["meadow"]));
      yield* dashboard.DisconnectGithub({ owner: meadow }, { headers: admin });
      assert.deepEqual<unknown>(yield* Stream.runHead(connected), Option.some([]));

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual<unknown>(
        entries.map(({ event }) => event),
        [
          { _tag: "GithubConnected", login: "gardener", owner: "gardener" },
          { _tag: "GithubConnected", login: "gardener", owner: "meadow" },
          { _tag: "GithubDisconnected", owner: "orchard" },
          { _tag: "GithubDisconnected", owner: "meadow" },
        ],
      );
      assert(!JSON.stringify(entries).includes("github_pat"));
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a settings client gets the same refusal for unknown and connected owners",
  liveEffect(() =>
    Effect.gen(function* () {
      const { fetch } = github();

      const hub = yield* installationWithMachine.pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );

      const cookie = yield* hub.signIn("owner");
      const { client, id } = yield* hub.grant(cookie, "read");
      yield* hub.rpc(cookie, {
        _tag: "Update",
        id,
        revision: 1,
        label: "Workshop",
        projects: "all",
        settingsWrite: true,
        historyRead: false,
      });
      yield* hub.dashboard
        .ConnectGithub({ owner: GithubOwner.make("orchard"), token }, { headers: { cookie } })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const { revision } = yield* client("Actions", { area: "github" });
      assert(revision);

      for (const owner of ["orchard", "unknown"]) {
        const refusal = yield* Effect.flip(
          client("Act", {
            action: "ChangeIgnoredGithubOwners",
            revision,
            input: { owner, ignored: true },
          }),
        );

        assert.match(refusal, {
          _tag: "InvalidAction",
          reason: "Choose an owner from the GitHub area.",
        });
      }
    }),
  ),
);

test(
  "an ignored owner stays ignored without a token, until someone stops ignoring or connects it",
  liveEffect(() => {
    const { fetch } = github();

    return Effect.gen(function* () {
      const { admin, dashboard, sql } = yield* setUp;
      const headers = { headers: admin };
      const orchard = GithubOwner.make("orchard");
      const meadow = GithubOwner.make("meadow");

      const status = dashboard
        .WatchGithub(undefined, headers)
        .pipe(Stream.runHead, Effect.map(Option.getOrNull));

      const connect = (owner: GithubOwner, secret: string) =>
        dashboard.ConnectGithub({ owner, token: secret }, headers);

      const change = (owner: GithubOwner, ignored: boolean) =>
        dashboard.ChangeIgnoredGithubOwners({ owner, ignored }, headers);

      yield* connect(orchard, token);
      yield* change(orchard, true);
      yield* change(meadow, true);
      yield* change(meadow, true);
      assert.deepEqual((yield* status)?.ignored, [meadow]);

      yield* dashboard.DisconnectGithub({ owner: orchard }, headers);
      assert.equal(yield* status, null);
      yield* connect(orchard, token);
      assert.deepEqual((yield* status)?.ignored, [meadow]);

      yield* change(meadow, false);
      assert.deepEqual((yield* status)?.ignored, []);

      yield* change(meadow, true);
      yield* connect(meadow, "github_pat_bee");
      assert.deepEqual((yield* status)?.ignored, []);

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual<unknown>(
        entries.map(({ event }) => event).filter(({ _tag }) => _tag.startsWith("Ignored")),
        [true, false, true].map((ignored) => ({
          _tag: "IgnoredGithubOwnersChanged",
          owner: "meadow",
          ignored,
        })),
      );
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
        .ConnectGithub({ owner: null, token: "github_pat_weed" }, { headers: admin })
        .pipe(Effect.flip);

      assert.equal(refused._tag, "GithubRejected");
      assert(!String(refused).includes("github_pat_weed"));

      const status = yield* dashboard
        .WatchGithub(undefined, { headers: admin })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(status, null);

      for (const attempt of [
        dashboard.ConnectGithub({ owner: null, token }, { headers: user }),
        dashboard.DisconnectGithub({ owner: GithubOwner.make("gardener") }, { headers: user }),
        dashboard.ChangeIgnoredGithubOwners(
          { owner: GithubOwner.make("gardener"), ignored: true },
          { headers: user },
        ),
        Stream.runHead(dashboard.WatchGithub(undefined, { headers: user })),
      ]) {
        assert.equal((yield* Effect.flip(attempt))._tag, "Forbidden");
      }
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a token GitHub stops accepting starts an alert, and repos keep what GitHub said before",
  liveEffect(() => {
    const { answerReadsWith, fetch } = github();
    answerReadsWith(() => Response.json({ message: "Bad credentials" }, { status: 401 }));

    return Effect.gen(function* () {
      const { admin, checkAlerts, dashboard, feed, checkouts, machineId } = yield* setUp;
      yield* dashboard.ConnectGithub({ owner: null, token }, { headers: admin });

      const [alert] = yield* checkAlerts().pipe(
        Effect.repeat({ until: (alerts) => alerts.length > 0 }),
        Effect.timeout("10 seconds"),
      );

      assert.match(alert, {
        condition: "integration-not-working",
        title: "GitHub refused the token for gardener",
        fixPath: "/settings/github",
      });

      const copy = newerOnGithub("orchard/pump", yield* DateTime.now);
      yield* checkouts.replace({ machineId, checkouts: [copy] });
      const current = yield* feed.current("user", true);
      assert.deepEqual(current.repositories[0]?.checkouts[0]?.checkout.github, copy.github);
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "replacing a token that expires soon clears its alert, and is recorded without either token",
  liveEffect(() => {
    const { fetch, tokenExpiries } = github();
    tokenExpiries.set(
      token,
      DateTime.formatIso(DateTime.add(DateTime.nowUnsafe(), { days: 3 }))
        .replace("T", " ")
        .replace(/\..*/, " UTC"),
    );

    return Effect.gen(function* () {
      const { admin, checkAlerts, dashboard, sql } = yield* setUp;
      const orchard = GithubOwner.make("orchard");
      yield* dashboard.ConnectGithub({ owner: orchard, token }, { headers: admin });

      const titlesBecome = (...titles: ReadonlyArray<string>) =>
        checkAlerts().pipe(
          Effect.map((alerts) => alerts.map(({ title }) => title)),
          Effect.repeat({ until: (shown) => isDeepStrictEqual(shown, titles) }),
          Effect.timeout("10 seconds"),
        );

      yield* titlesBecome("GitHub token for orchard expires soon");

      yield* dashboard.ConnectGithub(
        { owner: orchard, token: "github_pat_bee" },
        { headers: admin },
      );
      yield* titlesBecome();

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual<unknown>(
        entries.map(({ event }) => event),
        [
          { _tag: "GithubConnected", login: "gardener", owner: "orchard" },
          { _tag: "GithubConnected", login: "gardener", owner: "orchard", replaced: true },
        ],
      );
      assert(!JSON.stringify(entries).includes("github_pat"));
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a GitHub username personalises one person's queue on a shared hub, including direct reviews without a copy",
  liveEffect(() => {
    const { fetch, repositories } = github();
    repositories.set("orchard/pump", {
      id: "pump",
      open: [
        { number: 3, branch: "other", moreReviews: true },
        { number: 2, branch: "mine", mine: true, comments: 15 },
        {
          number: 1,
          branch: "review",
          review: true,
          team: "orchard/api",
          comments: 6,
          reviews: [
            { login: "gardener", state: "APPROVED" },
            { login: "reed", state: "APPROVED" },
            { login: "moss", state: "CHANGES_REQUESTED" },
          ],
        },
      ],
    });

    return Effect.gen(function* () {
      const { admin, user, dashboard, grant, machineId } = yield* setUp.pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );

      const query = {
        machine: null,
        filter: "personal",
        query: "",
        page: 0,
        repositories: null,
      } as const;

      yield* dashboard
        .ConnectGithub({ owner: null, token }, { headers: admin })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));

      const page = (headers: typeof user, machine: typeof machineId | null = null) =>
        dashboard.WatchPullRequests({ ...query, machine }, { headers }).pipe(
          Stream.filter((answer) => answer.total > 0),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

      const unknown = yield* page(admin);
      assert.equal(unknown.identified, false);
      assert.equal(unknown.rows.length, 3);
      assert.equal((yield* page(admin, machineId)).rows.length, 3);
      assert(unknown.rows.every((row) => row.section === "other"));

      const link = (username: string) =>
        dashboard
          .LinkGithub({ username }, { headers: user })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));

      const missing = yield* dashboard
        .LinkGithub({ username: "gardenre" }, { headers: admin })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch), Effect.flip);

      assert.match(missing, { message: "GitHub couldn't find that user. Check the username." });
      assert.match(yield* Effect.flip(link("piper_orchard")), { _tag: "GithubRejected" });
      yield* dashboard
        .LinkGithub({ username: "piper_orchard" }, { headers: admin })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      yield* dashboard.LinkGithub({ username: null }, { headers: admin });
      yield* link(" @Gardener ");

      const login = (headers: typeof user) =>
        dashboard
          .WatchGithubLogin(undefined, { headers })
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.match(yield* Effect.flip(link("gardenre")), {
        _tag: "GithubRejected",
        message: "GitHub couldn't find that user. Check the username.",
      });
      assert.match(yield* Effect.flip(link("github_pat_example")), {
        _tag: "GithubRejected",
        message: "Check the username. Use up to 39 letters, numbers, hyphens or underscores.",
      });
      assert.deepEqual(yield* login(user), { login: "gardener" });
      assert.deepEqual(yield* login(admin), { login: null });
      const linked = yield* page(user);
      assert.deepEqual(
        linked.rows.map((row) => [row.number, row.section, row.checks]),
        [
          [1, "review", "SUCCESS"],
          [2, "opened", "SUCCESS"],
        ],
      );
      assert.equal(linked.total, 3);
      assert.equal(linked.rows[0]?.status, "your-review");
      assert.match(linked.rows[1], {
        status: "ready",
        reviewDecision: "APPROVED",
        mergeStateStatus: "CLEAN",
        additions: 120,
        deletions: 35,
      });
      assert.deepEqual(
        (yield* page(user, machineId)).rows.map((row) => row.number),
        [1, 2],
      );
      assert.equal((yield* page(admin)).identified, false);
      const { client, env } = yield* grant(user.cookie, "read");
      const listed = yield* client("ReadPullRequests", { page: 0, machine: null });
      assert.equal(listed.rows.length, 3);
      const { call } = yield* connectMcp(env);
      const result = yield* call("repos-pulls");

      const pulls = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(PullRequestPage))(
        result.structuredContent,
      );

      assert.deepEqual<unknown>(reply(result), result.structuredContent);
      assert(pulls.latestReadAt !== null);
      assert.equal(pulls.total, 3);
      assert.match(pulls.rows[0], {
        comments: 6,
        reviewers: {
          approved: ["reed"],
          changesRequested: ["moss"],
          awaitingReview: ["gardener", "orchard/api"],
          partial: false,
        },
      });
      assert.equal(pulls.rows[2]?.reviewers?.partial, true);
      assert.match(reply(yield* call("repos-pulls", { sort: "comments", direction: "desc" })), {
        rows: [{ number: 2 }, { number: 1 }, { number: 3 }],
      });
      assert.deepEqual(pulls.rows[1], linked.rows[1]);
      assert.deepEqual(
        pulls.rows.map((row) => [row.number, row.copies.map((copy) => copy.machine)]),
        [
          [1, []],
          [2, [machineId]],
          [3, []],
        ],
      );
      assert.match(reply(yield* call("repos-pulls", { page: 1 })), { rows: [], total: 3 });
      assert.match(reply(yield* call("repos-pulls", { machine: machineId })), {
        rows: [{ number: 1 }, { number: 2 }],
      });
      assert.match(reply(yield* call("repos-pulls", { machine: randomUUID() })), {
        rows: [{ number: 1, copies: [] }],
      });
      assert(!("linked" in listed));
      assert(!JSON.stringify(listed).includes("gardener-id"));
      const { client: editor } = yield* grant(user.cookie, "edit");
      const projectId = randomUUID();
      yield* execute(editor, {
        _tag: "Create",
        projectId,
        name: "Orchard",
        commandId: randomUUID(),
      });
      const { client: limited, env: restricted } = yield* grant(user.cookie, "read", [projectId]);
      const reader = yield* connectMcp(restricted);
      assert.match(reply(yield* reader.call("repos-pulls")), { rows: [], total: 0 });
      assert.equal((yield* limited("ReadPullRequests", { page: 0, machine: null })).total, 0);
      yield* execute(editor, {
        _tag: "Link",
        projectId,
        linkId: randomUUID(),
        key: "remote:github.com/orchard/pump",
        purpose: "Irrigation",
        commandId: randomUUID(),
      });
      assert.equal((yield* limited("ReadPullRequests", { page: 0, machine: null })).total, 3);
      assert.match(reply(yield* reader.call("repos-pulls")), { rows: [{}, {}, {}], total: 3 });
      yield* dashboard.LinkGithub({ username: null }, { headers: user });
      assert.deepEqual(yield* login(user), { login: null });
      assert.equal((yield* page(user)).identified, false);
    });
  }),
);

test(
  "one machine reveals a transfer the hub cannot read, protecting every copy without blaming the token",
  liveEffect(() => {
    const { fetch, repositories } = github();
    repositories.delete("orchard/pump");

    return Effect.gen(function* () {
      const { machineId, checkouts, feed, admin, user, grant, dashboard } = yield* setUp.pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );

      const pull = {
        number: 2,
        title: "Repair valve",
        branch: "main",
        draft: false,
        url: "https://github.com/another/valve/pull/2",
      };

      const checkedAt = yield* DateTime.now;

      const transferred = {
        defaultBranch: "main",
        remoteSha: "tip",
        trackingSha: null,
        checkedAt,
        pullRequests: [pull],
        mergedPullRequests: [],
      };

      yield* checkouts.replace({
        machineId,
        checkouts: [
          { ...checkoutOf("orchard/pump", { _tag: "Repositories" }), github: transferred },
          {
            ...checkoutOf("orchard/pump", { _tag: "Repositories" }),
            path: "/work/other-copy",
            github: { ...transferred, pullRequests: [] },
          },
          newerOnGithub("orchard/well", checkedAt),
        ],
      });
      yield* feed.invalidate;
      const fleet = yield* feed.current("user");
      assert.deepEqual(
        fleet.repositories[0]?.checkouts.map(({ checkout }) => checkout.github),
        [null, null],
      );

      yield* dashboard
        .ConnectGithub({ owner: GithubOwner.make("orchard"), token }, { headers: admin })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));

      const status = yield* dashboard.WatchGithub(undefined, { headers: admin }).pipe(
        Stream.filter((reading) => Boolean(reading?.checkedAt)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(status?.moves, [{ path: "orchard/pump", renamedTo: null }]);
      assert.deepEqual(status?.owners[0]?.unreadable, ["orchard/well"]);
      const { env } = yield* grant(user.cookie, "read");
      const { call } = yield* connectMcp(env);
      assert.match(reply(yield* call("repos-pulls")), {
        transferred: ["orchard/pump"],
        transferHint:
          /git remote set-url origin <new-url>.*After FleetFrog rescans, use Edit repo in each linked project/,
      });
      const after = yield* feed.current("user", true);
      assert.deepEqual(
        after.repositories.find((repo) => repo.name === "well")?.checkouts[0]?.checkout.github,
        newerOnGithub("orchard/well", checkedAt).github,
      );
    });
  }),
);

test(
  "connecting another owner's token preserves the machine's newer commits mark",
  liveEffect(() => {
    const { fetch } = github();

    return Effect.gen(function* () {
      const { machineId, checkouts, feed, admin, dashboard } = yield* setUp;
      const copy = newerOnGithub("meadow/hive", yield* DateTime.now);
      yield* checkouts.replace({ machineId, checkouts: [copy] });
      yield* feed.invalidate;

      const check = Effect.gen(function* () {
        const fleet = yield* feed.current("user", true);
        const checkout = fleet.repositories[0]?.checkouts[0]?.checkout;
        assert(checkout);
        const summary = summariseCheckout(checkout);
        assert(summary._tag === "Read");
        assert.equal(summary.remoteMoved, true);
        assert.deepEqual(checkout.github, copy.github);
      });

      yield* check;
      yield* dashboard.ConnectGithub(
        { owner: GithubOwner.make("orchard"), token },
        { headers: admin },
      );

      const status = yield* dashboard.WatchGithub(undefined, { headers: admin }).pipe(
        Stream.filter((reading) => Boolean(reading?.checkedAt)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(status?.owners.find(({ owner }) => owner === "meadow")?.unreadable, [
        "meadow/hive",
      ]);
      yield* check;
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);
