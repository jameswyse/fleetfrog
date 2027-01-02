import { DateTime, Effect, Exit, Layer, Queue, Schema, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { RpcClient } from "effect/rpc";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { connection, makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { Approval } from "@fleetfrog/protocol/dashboard/approvals";
import { ClientRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, live } from "../fleet/testFleet.ts";
import { at, skillFile, skillItem } from "../skills/testSkills.ts";
import { ApprovalPage } from "./ApprovalPage.ts";

import type { RequestId } from "effect/rpc/RpcMessage";

const texts = new Map<string, string>();

const fileOf = (path: string, text: string, executable = false) => {
  const file = skillFile(path, text, { executable });
  texts.set(file.checksum, text);

  return file;
};

const readPayload = Schema.decodeUnknownSync(Schema.Struct({ checksum: Schema.String }));

const skillFiles = Layer.effect(
  OwnerClient,
  Effect.gen(function* () {
    const asked = yield* Queue.unbounded<{ id: RequestId; checksum: string }>();

    const { client, write } = yield* RpcClient.makeNoSerialization(ClientRpcs, {
      flatten: true,
      onFromClient: ({ message }) =>
        message._tag === "Request" && message.tag === "ReadSkillFile"
          ? Queue.offer(asked, { id: message.id, ...readPayload(message.payload) })
          : Effect.void,
    });

    yield* Queue.take(asked).pipe(
      Effect.flatMap(({ id, checksum }) =>
        write({
          _tag: "Exit",
          clientId: 0,
          requestId: id,
          exit: Exit.succeed(new TextEncoder().encode(texts.get(checksum))),
        }),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    return yield* makeOwnerClient(() => Effect.succeed(connection(client, Effect.void)));
  }),
);

const notes = fileOf("notes.md", "Keep away from stems.\n");

const mulch = {
  name: "mulch",
  before: skillItem("mulch", [fileOf("SKILL.md", "# Mulch\n\nSpread it thinly.\n"), notes]),
  after: skillItem("mulch", [
    fileOf("SKILL.md", "# Mulch\n\nSpread it thickly.\n<!-- Water\u200B first -->\n"),
    fileOf("spread.sh", "rake --all\n", true),
    notes,
  ]),
  editedAt: at,
  editedBy: "Notebook",
};

const graft = {
  name: "graft",
  before: null,
  after: skillItem("graft", [
    fileOf("SKILL.md", "Join the scion.\n"),
    fileOf("setup.py", "print('bind')\n"),
  ]),
  editedAt: at,
  editedBy: null,
};

const prune = {
  name: "prune",
  before: skillItem("prune", [fileOf("SKILL.md", "Cut above a bud.\n")]),
  after: null,
  editedAt: at,
  editedBy: null,
};

const request = Approval.cases.Waiting.make({
  action: "PublishSkills",
  name: "3 changes",
  machine: null,
  client: "Notebook",
  reason: null,
  requestedAt: at,
  expiresAt: DateTime.add(at, { hours: 24 }),
  revision: "first",
  findings: { _tag: "PublishSkills", after: 1, changes: [mulch, graft, prune] },
  checking: false,
  problem: null,
});

const card = (name: string) => HtmlLocator.role("region", { name });

test(
  "the owner reads every changed file before approving, and only included changes are sent",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, write, hub } = yield* testDashboard;
      const id = "6a1f1f0e-7a5b-4c56-8a9c-0d3c5c0e6f11";

      const services = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.make(live(fleet))),
          skillFiles,
          Layer.mock(SessionService, {}),
          Reactivity.layer,
        ),
      );

      const play = yield* HtmlPlay.make(ApprovalPage, { id, user: admin }).pipe(
        Effect.provide(services),
      );

      const watch = yield* Queue.take(requests);
      assert.equal(watch.tag, "WatchApproval");
      yield* write({ _tag: "Chunk", clientId: 0, requestId: watch.id, values: [request] });
      yield* TestHost.settle;

      const shows = (name: string, text: string) =>
        play.expect(Locator.text(text).pipe(Locator.inside(card(name)))).toExist();

      yield* shows("mulch", "Spread it thinly.");
      yield* shows("mulch", "Spread it thickly.");
      yield* shows("mulch", "<!-- Water");
      yield* shows("mulch", "rake --all");
      yield* shows("mulch", "Executable");
      yield* shows("mulch", "Edited by Notebook");
      yield* shows("graft", "Join the scion.");
      yield* shows("graft", "print('bind')");
      yield* shows("prune", "Cut above a bud.");
      yield* play.expect(Locator.text("notes.md")).toBeAbsent();

      yield* play
        .expect(HtmlLocator.role("link", { name: "mulch" }))
        .toHaveAttribute("target", "_blank");

      yield* play.click(HtmlLocator.role("checkbox", { name: "Include graft" }));
      yield* play.click(HtmlLocator.role("button", { name: "Approve and publish 2 changes" }));
      assert.match(yield* Queue.take(requests), {
        tag: "Approve",
        payload: { id, revision: "first", leaveOut: ["graft"] },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
