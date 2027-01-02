import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import {
  at,
  controlledHub,
  fleet,
  live,
  machine,
  offline,
  statsOnly,
} from "#/features/fleet/testFleet.ts";
import { libraryFolderWarnings } from "@fleetfrog/protocol/domain/agentSettings";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AgentSettings } from "./AgentSettings.ts";

const online = {
  ...machine,
  connection: {
    _tag: "Online",
    since: at,
    capabilities: {
      allowedTiers: ["management"],
      policyReadable: true,
      updatesItself: true,
      settings: { revision: "current", hasSend: true, hasReceive: true },
    },
  },
} as const;

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const open = Effect.fnUntraced(function* (detail: boolean) {
  const { hub, sent, state, write } = yield* controlledHub;

  const refresh = (connected: boolean) =>
    SubscriptionRef.set(
      state,
      live({
        ...fleet,
        machines: [connected ? online : { ...online, connection: offline.connection }],
      }),
    );

  yield* refresh(detail);
  const route = AppRoute.AgentSettings({ search: detail ? { machine: machine.id } : {} });

  const play = yield* HtmlPlay.make(AgentSettings, { admin: true, route }).pipe(
    Effect.provide(yield* Layer.build(hub)),
  );

  const answerWith = Effect.fnUntraced(function* (library?: ReadonlyArray<string>) {
    const request = yield* Queue.take(sent);
    assert.match(request.payload, { machineId: machine.id, operation: { _tag: "Folders" } });

    const folders = {
      send: ["/out"],
      receive: ["/in"],
      excluded: ["/work\u200b "],
      ...(library && { library }),
    };

    yield* write({
      _tag: "Exit",
      clientId: 0,
      requestId: request.id,
      exit: Exit.succeed({ folders, problem: null }),
    });
    yield* TestHost.settle;
  });

  return { play, refresh, sent, answer: answerWith(), answerWith };
});

test(
  "selecting a machine that came online after opening Send files loads its folders",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, refresh, answer, sent } = yield* open(false);
      yield* play.click(button("Change permission"));
      yield* play.click(button(/^Send files/));
      yield* refresh(true);
      yield* TestHost.settle;
      yield* play.change(HtmlLocator.role("checkbox", { name: /Select all/ }), { checked: true });
      assert.equal(yield* Queue.size(sent), 1);
      yield* answer;
      yield* play.expect(Locator.text("/out")).toExist();
      yield* play.click(button("Turn on for 1 machine"));
      assert.match((yield* Queue.take(sent)).payload, {
        operation: { _tag: "Permission", tier: "send", allow: true },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a pasted exclusion ignores leading spaces and shows trailing spaces in the folder name",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer } = yield* open(true);
      yield* play.click(button("Folders"));
      yield* answer;
      yield* play.type(HtmlLocator.role("textbox", { name: "Folder to exclude" }), " /work ");
      yield* play.click(button("Exclude folder"));
      const paths = () => play.root.all(Locator.tag("code")).map(Locator.textOf);

      assert(paths().includes("/work\\u{20}"));
      assert(paths().includes("/work\\u{200b}\\u{20}"));
      yield* play.click(button("Cancel"));
      assert(!paths().includes("/work\\u{20}"));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an admin chooses a folder inside the home folder to show in the Library",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerWith, sent } = yield* open(true);
      yield* play.click(button("Folders"));
      yield* answerWith(["/Users/dev/Garden"]);
      yield* play.expect(Locator.text("Shown in the Library")).toExist();
      yield* play.expect(Locator.text("/Users/dev/Garden")).toExist();

      const folder = HtmlLocator.role("textbox", { name: "Folder to show in the Library" });
      yield* play.type(folder, "/Users/dev/Shed");
      yield* play.click(button("Show folder"));
      yield* play
        .expect(
          Locator.text(
            `${libraryFolderWarnings.ShowInLibrary} ${libraryFolderWarnings.turnsOnSaved}`,
          ),
        )
        .toExist();
      assert.equal(play.root.all(Locator.text("/Users/dev/Garden")).length, 2);
      yield* play.click(button("Show folder in the Library"));
      assert.match((yield* Queue.take(sent)).payload, {
        revision: "current",
        operation: { _tag: "ShowInLibrary", path: "/Users/dev/Shed" },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "showing the first folder in the Library says it turns the permission on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerWith } = yield* open(true);
      yield* play.click(button("Folders"));
      yield* answerWith([]);
      const folder = HtmlLocator.role("textbox", { name: "Folder to show in the Library" });
      yield* play.type(folder, "/Users/dev/Shed");
      yield* play.click(button("Show folder"));
      yield* play
        .expect(
          Locator.text(`${libraryFolderWarnings.ShowInLibrary} ${libraryFolderWarnings.turnsOn}`),
        )
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a folder outside the home folder gets the command to run on the machine instead",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerWith, sent } = yield* open(true);
      yield* play.click(button("Folders"));
      yield* answerWith([]);
      const folder = HtmlLocator.role("textbox", { name: "Folder to show in the Library" });
      yield* play.type(folder, "/srv/team files");
      yield* play
        .expect(Locator.text("fleetfrog agent allow library-folders '/srv/team files'"))
        .toExist();
      assert.equal(yield* Queue.size(sent), 0);
      yield* play.type(folder, "team files");
      yield* play.expect(Locator.text("Enter the folder's full path.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an agent that can't show folders in the Library has no list for them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer } = yield* open(true);
      yield* play.click(button("Folders"));
      yield* answer;
      yield* play.expect(Locator.text("Excluded from session collection")).toExist();
      assert.equal(play.root.query(Locator.text("Shown in the Library")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "agent permissions leave out a machine whose agent has none, and explain it when opened",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state } = yield* controlledHub;
      yield* SubscriptionRef.set(state, live({ ...fleet, machines: [online, statsOnly] }));
      const context = yield* Layer.build(hub);

      const page = (search: { readonly machine?: typeof statsOnly.id }) =>
        HtmlPlay.make(AgentSettings, {
          admin: true,
          route: AppRoute.AgentSettings({ search }),
        }).pipe(
          Effect.provide(context),
          Effect.map(({ root }) => root),
        );

      const list = yield* page({});
      assert.greaterThan(list.all(Locator.text("studio")).length, 0);
      assert(list.query(Locator.text("1 of 1 online")));
      assert.equal(list.all(Locator.text("orchard-pc")).length, 0);

      const detail = yield* page({ machine: statsOnly.id });
      assert(detail.query(Locator.text("This agent has no permissions to change.")));
      assert.equal(detail.query(Locator.text("Git actions")), undefined);

      yield* SubscriptionRef.set(state, live({ ...fleet, machines: [statsOnly] }));
      yield* TestHost.settle;
      const empty = yield* page({});
      assert(
        empty.query(Locator.text("The agents on your machines have no permissions to change.")),
      );
      assert.equal(empty.query(button("Change permission")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const [permission, field, label] of [
  ["t3-projects", "allowsT3Projects", "Sync projects to T3 Code"],
  ["skills", "allowsSkills", "Install skills and instructions"],
] as const) {
  for (const { reported, offline: away, allows, status, title } of [
    {
      reported: "allows it",
      offline: false,
      allows: true,
      status: "On",
      title: /^Turn off (?:Sync|Install) /,
    },
    {
      reported: "doesn't allow it",
      offline: false,
      allows: false,
      status: "Off",
      title: /^Turn on (?:Sync|Install) /,
    },
    {
      reported: "is too old to know it",
      offline: false,
      allows: undefined,
      status: "Off",
      title: /^Update the agent first\.$/,
    },
    { reported: "is offline", offline: true, allows: true, status: "On", title: / · On$/ },
    {
      reported: "went offline before its agent knew it",
      offline: true,
      allows: undefined,
      status: "Unknown",
      title: / · Unknown$/,
    },
  ]) {
    test(
      `${label} shows ${status} for a machine that ${reported}`,
      testEffect(() =>
        Effect.gen(function* () {
          const { hub, state } = yield* controlledHub;

          const shown = {
            ...online,
            ...(away && {
              connection: { ...offline.connection, lastPermissions: ["management"] as const },
            }),
            ...(!away && {
              connection: {
                ...online.connection,
                capabilities: {
                  ...online.connection.capabilities,
                  permissions: { ...(allows !== undefined && { [permission]: allows }) },
                },
              },
            }),
            ...(allows !== undefined && { [field]: allows }),
          };

          yield* SubscriptionRef.set(state, live({ ...fleet, machines: [shown] }));

          const play = yield* HtmlPlay.make(AgentSettings, {
            admin: true,
            route: AppRoute.AgentSettings({ search: {} }),
          }).pipe(Effect.provide(yield* Layer.build(hub)));

          const cells = ["button", "span"]
            .flatMap((tag) => play.root.all(Locator.tag(tag)))
            .flatMap(({ attrs }) => {
              const name = attrs?.["aria-label"] ?? attrs?.title;
              const shows = name?.startsWith(`${label} on `);

              return shows ? [{ status: name?.split(" · ").at(-1), title: attrs?.title }] : [];
            });

          assert.equal(cells.length, 1);
          assert.equal(cells[0]?.status, status);
          assert.match(cells[0]?.title, title);
        }).pipe(Effect.provide(TestHost.layer())),
      ),
    );
  }
}
