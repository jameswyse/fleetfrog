import { Effect, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { GithubPage } from "./GithubPage.ts";

import type { GithubStatus } from "@fleetfrog/protocol/domain/github";

const button = (name: string) => HtmlLocator.role("button", { name });

const status: GithubStatus = {
  owners: [
    {
      owner: GithubOwner.make("gardener"),
      token: { login: "Gardener", rejected: false },
      read: 3,
      unreadable: [],
    },
    { owner: GithubOwner.make("orchard"), token: null, read: 0, unreadable: ["orchard/pump"] },
  ],
  checkedAt: null,
  failure: null,
  onlyOwn: 0,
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
      yield* play.click(button("Connect for orchard"));
      yield* play.expect(HtmlLocator.role("dialog", { name: "Connect orchard" })).toExist();

      const link = play.root.get(HtmlLocator.role("link", { name: /orchard on GitHub/u }));
      const { searchParams } = new URL(link.attrs?.href ?? "");
      assert.equal(searchParams.get("target_name"), "orchard");
      assert.equal(searchParams.get("pull_requests"), "read");

      yield* play.click(button("Close"));
      yield* play.expect(button("Connect for orchard")).toBeFocused();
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
        token: { login: "Gardener", rejected: true },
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
