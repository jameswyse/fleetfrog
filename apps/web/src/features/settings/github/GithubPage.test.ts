import { DateTime, Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { laptop, testCheckout, testFleet, testMachine } from "@fleetfrog/protocol/domain/testFleet";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { updateOrigin } from "./GithubMoves.ts";
import { GithubPage } from "./GithubPage.ts";

import type { GithubStatus } from "@fleetfrog/protocol/domain/github";

const button = (name: string) => HtmlLocator.role("button", { name });

const status: GithubStatus = {
  moves: [],
  owners: [
    {
      owner: GithubOwner.make("gardener"),
      token: {
        login: "Gardener",
        rejected: false,
        needsActions: true,
        expiresAt: DateTime.makeUnsafe("2027-01-15"),
      },
      read: 3,
      unreadable: [],
    },
    { owner: GithubOwner.make("orchard"), token: null, read: 0, unreadable: ["orchard/pump"] },
  ],
  checkedAt: null,
  failure: null,
  ignored: [],
};

test(
  "an owner without a token names what can't be read, and GitHub opens with that owner chosen",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(GithubPage, {}).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.never)]),
      );

      const { id: requestId } = yield* Queue.take(requests);
      yield* write({ _tag: "Chunk", clientId: 0, requestId, values: [status] });

      yield* play.expect(Locator.text("orchard/pump")).toExist();
      yield* play.expect(Locator.text("Token expires")).toExist();
      const edit = play.root.get(HtmlLocator.role("link", { name: "gardener token" }));
      assert.equal(edit.attrs?.href, "https://github.com/settings/personal-access-tokens");
      yield* play.expect(Locator.text("read access to Actions")).toExist();
      yield* play.click(button("Connect for orchard"));
      yield* play.expect(HtmlLocator.role("dialog", { name: "Connect orchard" })).toExist();

      const link = play.root.get(HtmlLocator.role("link", { name: /orchard on GitHub/u }));
      const { searchParams } = new URL(link.attrs?.href ?? "");
      assert.equal(searchParams.get("target_name"), "orchard");
      assert.equal(searchParams.get("pull_requests"), "read");
      assert.equal(searchParams.has("organization_administration"), false);
      yield* play.change(
        HtmlLocator.role("checkbox", {
          name: /Administration access under Organization permissions/,
        }),
        {
          checked: true,
        },
      );
      const updated = play.root.get(HtmlLocator.role("link", { name: /orchard on GitHub/u }));
      const permissions = new URL(updated.attrs?.href ?? "").searchParams;
      assert.equal(permissions.get("organization_administration"), "read");
      assert.equal(permissions.has("plan"), false);

      yield* play.click(button("Close"));
      yield* play.expect(button("Connect for orchard")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an owner can be ignored, and brought back from the group at the end",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* playWithToasts((h) => GithubPage(h, { props: {} })).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.never)]),
      );

      const { id: requestId } = yield* Queue.take(requests);
      const answer = { _tag: "Chunk" as const, clientId: 0, requestId };
      yield* write({ ...answer, values: [status] });

      yield* play.click(button("Ignore orchard"));
      const ignoring = yield* Queue.take(requests);
      assert.deepEqual<unknown>(
        [ignoring.tag, ignoring.payload],
        ["ChangeIgnoredGithubOwners", { owner: "orchard", ignored: true }],
      );

      const [gardener] = status.owners;
      assert(gardener);
      yield* write({
        ...answer,
        values: [{ ...status, owners: [gardener], ignored: [GithubOwner.make("orchard")] }],
      });
      yield* write({ _tag: "Exit", clientId: 0, requestId: ignoring.id, exit: Exit.void });
      yield* play.expect(Locator.text("Ignored (1)")).toExist();
      yield* play.expect(HtmlLocator.role("heading", { name: "GitHub" })).toBeFocused();
      assert(!play.root.query(button("Connect for orchard")));

      const restore = HtmlLocator.role("button", { name: "Stop ignoring orchard", hidden: true });
      yield* play.click(restore);
      const restoring = yield* Queue.take(requests);
      assert.deepEqual<unknown>(restoring.payload, { owner: "orchard", ignored: false });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: restoring.id,
        exit: Exit.fail(new Forbidden()),
      });
      const failure = noticeSaying("Not saved");
      yield* play.expect(failure).toExist();
      yield* play.click(restore);
      yield* play.expect(failure).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "once GitHub has refused the only token, the page no longer says it's reading",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(GithubPage, {}).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.never)]),
      );

      const { id: requestId } = yield* Queue.take(requests);
      const owner = GithubOwner.make("gardener");

      const refused = {
        owner,
        token: { login: "Gardener", rejected: true, expiresAt: null },
        read: 0,
        unreadable: [],
      };

      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId,
        values: [{ ...status, owners: [refused] }],
      });

      yield* play.expect(button("Replace token for gardener")).toExist();
      assert.equal(play.root.query(Locator.text("Reading pull requests…")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const readAt = DateTime.makeUnsafe("2026-12-20T00:00:00Z");
const keyOf = (name: string) => RepositoryKey.make(`remote:github.com/gardener/${name}`);

const reading = (name: string, count: number) => ({
  key: keyOf(name),
  onlyOwn: false,
  readAt,
  pullRequests: Array.from({ length: count }, (_, index) => ({
    number: index + 1,
    title: "Water the beds",
    url: `https://github.com/gardener/${name}/pull/${index + 1}`,
    branch: `bed-${index + 1}`,
    draft: false,
  })),
});

for (const { counts, found } of [
  { counts: { beds: 2, shed: 1, gate: 0 }, found: "3 open pull requests in 2 repositories" },
  { counts: { beds: 0 }, found: "No open pull requests" },
]) {
  test(
    `Settings says what connecting GitHub found: ${found}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { requests, hub, write } = yield* testDashboard;

        const checkouts = Object.keys(counts).map((name) =>
          testCheckout(`/work/${name}`, {
            _tag: "Remote",
            host: "github.com",
            path: `gardener/${name}`,
          }),
        );

        const fleet = buildFleet({
          ...testFleet([testMachine(laptop), checkouts]),
          pullRequests: new Map(
            Object.entries(counts).map(([name, count]) => [keyOf(name), reading(name, count)]),
          ),
        });

        const live = { status: "Live" as const, snapshot: { fleet, receivedAt: readAt } };

        const play = yield* HtmlPlay.make(GithubPage, {}).pipe(
          Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.make(live))]),
        );

        const { id: requestId } = yield* Queue.take(requests);
        const answer = { _tag: "Chunk" as const, clientId: 0, requestId };

        yield* write({ ...answer, values: [status] });
        yield* play.expect(Locator.text("Reading pull requests…")).toExist();
        yield* play.expect(Locator.text(found)).toBeAbsent();

        yield* write({ ...answer, values: [{ ...status, checkedAt: readAt }] });
        yield* play.expect(Locator.text(found)).toExist();
        const link = play.root.query(HtmlLocator.role("link", { name: found }));
        assert.equal(link?.attrs?.href, found.startsWith("No") ? undefined : "/repos?summary=true");
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test("origin commands preserve the transport and never copy credentials or an unverified path", () => {
  const command = (url: string | null, to = "Gardener/Grove") =>
    updateOrigin(url, "gardener/beds", to);

  assert.equal(
    command("https://user:password@github.com/gardener/beds.git"),
    "git remote set-url origin https://github.com/Gardener/Grove.git",
  );
  assert.equal(
    command("git@github.com:gardener/beds.git"),
    "git remote set-url origin git@github.com:Gardener/Grove.git",
  );
  assert.equal(
    command("ssh://user@github.com/gardener/beds"),
    "git remote set-url origin ssh://git@github.com/Gardener/Grove.git",
  );
  assert.equal(command(null), null);
  assert.equal(command("git://github.com/gardener/beds"), null);
  assert.equal(command("https://github.com/gardener/other"), null);
  assert.equal(command("https://github.com/gardener/beds", "gardener/grove && echo nope"), null);
});

test(
  "GitHub settings distinguish renamed and transferred repos and count a pull request once",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const checkouts = ["beds", "grove"].map((name) => ({
        ...testCheckout(`/work/${name}`, {
          _tag: "Remote" as const,
          host: "github.com",
          path: `gardener/${name}`,
        }),
        originUrl: `git@github.com:gardener/${name}.git`,
        worktree: { _tag: "Linked" as const, mainPath: `/work/${name}.git` },
        github:
          name === "grove"
            ? {
                defaultBranch: "main",
                remoteSha: "tip",
                trackingSha: null,
                checkedAt: readAt,
                pullRequests: [],
                mergedPullRequests: [
                  {
                    number: 2,
                    url: "https://github.com/gardener/grove/pull/2",
                    branch: "bed-2",
                    sha: "tip",
                  },
                ],
              }
            : null,
      }));

      const fleet = buildFleet({
        ...testFleet([testMachine(laptop, "Workshop"), checkouts]),
        pullRequests: new Map(
          ["beds", "grove"].map((name) => [
            keyOf(name),
            {
              ...reading("grove", 2),
              key: keyOf(name),
              ...(name === "beds" && { renamedTo: "gardener/grove" }),
            },
          ]),
        ),
      });

      const live = { status: "Live" as const, snapshot: { fleet, receivedAt: readAt } };

      const play = yield* HtmlPlay.make(GithubPage, {}).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.make(live))]),
      );

      const { id: requestId } = yield* Queue.take(requests);
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId,
        values: [
          {
            ...status,
            checkedAt: readAt,
            moves: [
              { path: "gardener/beds", renamedTo: "gardener/grove" },
              { path: "gardener/gate", renamedTo: null },
            ],
          },
        ],
      });
      yield* play.expect(Locator.text("1 open pull request in 1 repository")).toExist();
      yield* play.expect(Locator.text("changed owners. Check the remote.")).toExist();
      yield* play.expect(Locator.text("Update origin on Workshop.")).toExist();
      assert(
        play.root.query(
          HtmlLocator.role("button", {
            name: "Copy command for /work/beds on Workshop",
            hidden: true,
          }),
        ),
      );
      yield* play
        .expect(Locator.text("git remote set-url origin git@github.com:gardener/grove.git"))
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
