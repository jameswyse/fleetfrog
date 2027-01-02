import { DateTime, Effect, Layer, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testProjectHub } from "#/rpc/testProjectHub.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { snapshot, testSessionHub } from "../../sessions/testSessions.ts";
import { ClientSettings } from "./ClientSettings.ts";

const browserPage = Effect.acquireRelease(
  Effect.sync(() =>
    Object.assign(globalThis, { window: { location: { origin: "https://hub.example.test" } } }),
  ),
  () => Effect.sync(() => Reflect.deleteProperty(globalThis, "window")),
);

const grant = (id: string, label: string) => ({
  id,
  label,
  revision: 1,
  access: "read" as const,
  projects: "all" as const,
  historyRead: false,
  signedIn: { through: "client.example.test", at: "2026-12-01T00:00:00.000Z" },
  lastUsedAt: null,
});

test(
  "returning to an open Clients page shows a client allowed in another tab, keeps the list meanwhile, and still checks every five minutes",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, hold, layer } = yield* testSessionHub;
      grants.push(grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"));

      const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      const listed = () =>
        play.root.all(HtmlLocator.role("heading", { level: 3 })).map(Locator.textOf);

      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop"]);

      yield* TestHost.setVisible(false);
      grants.push(grant("fd30f838-f7af-4a57-a558-d567d9bd73bc", "Orchard notebook"));
      const { release } = yield* hold("ListGrants");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop"]);
      assert.equal(play.root.query(Locator.text("Loading clients…")), undefined);

      yield* release;
      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop", "Orchard notebook"]);

      grants.pop();
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a client names a project added while Clients is open",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, ownerLayer } = yield* testSessionHub;
      const projects = yield* SubscriptionRef.make(snapshot);
      const hub = yield* testProjectHub(() => SubscriptionRef.changes(projects));
      const [project] = snapshot.projects;
      assert(project);
      const added = { ...project, projectId: crypto.randomUUID(), name: "Garden" };
      grants.push({
        ...grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"),
        projects: [added.projectId],
      });

      const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(Layer.merge(hub.layer, ownerLayer))),
      );

      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Can read Unknown project")));
      yield* SubscriptionRef.set(projects, {
        ...snapshot,
        projects: [...snapshot.projects, added],
      });
      yield* TestHost.settle;
      assert(play.root.query(Locator.text(`Can read ${added.name}`)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a client's projects are counted when their names can't load",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, interruptOnly, recover, layer } = yield* testSessionHub;
      yield* interruptOnly("WatchProjects");
      const [first, second] = snapshot.projects;
      assert(first && second);
      grants.push({
        ...grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"),
        projects: [first.projectId, second.projectId],
      });

      const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Couldn’t load project names.")));
      assert(play.root.query(Locator.text("Can read 2 projects")));
      yield* recover;
      yield* TestClock.adjust("2 seconds");
      yield* TestHost.settle;
      assert(play.root.query(Locator.text(`Can read ${first.name}`)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a token whose creation wasn't confirmed can be found by the ID in the notice",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, interruptOnly, layer } = yield* testSessionHub;
      yield* interruptOnly("IssueGrant");

      const play = yield* playWithToasts((h) =>
        ClientSettings(h, { props: { owner: "tester" } }),
      ).pipe(Effect.provide(yield* Layer.build(layer)));

      yield* TestHost.settle;
      yield* play.click(HtmlLocator.role("button", { name: "Create token" }));
      yield* play.type(HtmlLocator.role("textbox", { name: "Client name" }), "Office");
      yield* play.click(
        Locator.inside(
          HtmlLocator.role("dialog"),
          HtmlLocator.role("button", { name: "Create token" }),
        ),
      );
      yield* TestHost.settle;

      const notice = noticeSaying("didn’t confirm");
      const [id] = /[\da-f-]{36}/.exec(Locator.textOf(play.root.get(notice))) ?? [];
      assert(id);

      const listedId = Locator.and(Locator.tag("code"), Locator.text(id));
      assert.equal(play.root.query(listedId), undefined);

      yield* TestHost.setVisible(false);
      grants.push({ ...grant(id, "Office"), signedIn: null });
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert(play.root.query(listedId));

      yield* play.click(HtmlLocator.role("button", { name: /^Revoke/ }));
      yield* TestHost.settle;
      assert.equal(play.root.query(notice), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "revoking a client's access removes it from the list and says so",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, layer } = yield* testSessionHub;
      grants.push(grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"));

      const play = yield* playWithToasts((h) =>
        ClientSettings(h, { props: { owner: "tester" } }),
      ).pipe(Effect.provide(yield* Layer.build(layer)));

      yield* TestHost.settle;
      yield* play.click(HtmlLocator.role("button", { name: /^Revoke/ }));
      yield* play.click(HtmlLocator.role("button", { name: "Revoke access" }));
      yield* TestHost.settle;
      assert.equal(play.root.query(HtmlLocator.role("heading", { level: 3 })), undefined);

      assert(play.root.query(noticeSaying("Access revoked.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "only a client allowed to edit the skills draft is listed as able to",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, layer } = yield* testSessionHub;

      grants.push(
        { ...grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"), skillsEdit: true },
        { ...grant("fd30f838-f7af-4a57-a558-d567d9bd73bc", "Office"), skillsEdit: false },
      );

      const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* TestHost.settle;
      const clients = play.root.all(HtmlLocator.role("listitem")).map(Locator.textOf);
      assert.match(clients, [
        /Workshop.*Can’t read sessions · Can edit the skills draft/,
        /^Office(?!.*skills draft)/,
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "each client says when it was last used, or that no use is recorded",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, layer } = yield* testSessionHub;
      yield* TestClock.setTime(Date.parse("2026-12-20T12:00:00Z"));

      grants.push(
        {
          ...grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"),
          lastUsedAt: DateTime.makeUnsafe("2026-12-20T09:00:00Z"),
        },
        grant("fd30f838-f7af-4a57-a558-d567d9bd73bc", "Office"),
      );

      const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Last used 3 hours ago")));
      assert(play.root.query(Locator.text("No use recorded yet")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { failure, message, slow } of [
  { failure: "interrupt", message: "Couldn’t load your clients.", slow: "ListGrants" },
  { failure: "refuse", message: "The hub refused this request.", slow: "ListGrants" },
  { failure: "refuseProjects", message: "The hub refused this request.", slow: "WatchProjects" },
] as const) {
  test(
    `trying Clients again shows each try until ${slow} answers, then the clients (${failure})`,
    testEffect(() =>
      Effect.gen(function* () {
        yield* browserPage;
        const hub = yield* testSessionHub;
        hub.grants.push(grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"));
        yield* hub[failure];

        const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
          Effect.provide(yield* Layer.build(hub.layer)),
        );

        const shows = (name: string) => {
          assert(play.root.query(Locator.text(message)));

          return play.root.query(HtmlLocator.role("button", { name })) !== undefined;
        };

        yield* TestHost.settle;
        yield* play.click(HtmlLocator.role("button", { name: "Try again" }));
        yield* TestHost.settle;
        assert(shows("Trying again…"));
        yield* TestClock.adjust("500 millis");
        yield* TestHost.settle;
        assert(shows("Try again"));

        const { release } = yield* hub.hold(slow);
        yield* play.click(HtmlLocator.role("button", { name: "Try again" }));
        yield* TestClock.adjust("5 seconds");
        yield* TestHost.settle;
        assert(shows("Trying again…"));

        yield* hub.recover;
        yield* release;
        yield* TestHost.settle;
        assert.equal(play.root.query(Locator.text(message)), undefined);
        assert(play.root.query(HtmlLocator.role("heading", { name: "Workshop" })));
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
