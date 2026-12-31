import { Effect, Queue, Exit, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { MachineNotFound, MenuBarUnavailable } from "@fleetfrog/protocol/dashboard/rpcs";
import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetPage } from "./FleetPage.ts";
import { MachinePage } from "./MachinePage.ts";
import {
  at,
  machine,
  offline,
  statsOnly,
  live,
  fleet,
  controlledHub,
  homelab,
  unconfirmedHub,
  unconfirmed,
  takeRequest,
  tailscaleDevice,
} from "./testFleet.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const settings = (machineId: MachineId) =>
  AppRoute.Machine({ params: { machineId }, search: { tab: "settings" } });

for (const { management, offers } of [
  { management: true, offers: "a button to turn it on" },
  { management: false, offers: "the command to run there" },
]) {
  test(
    `a machine that turned Repositories off itself shows ${offers}`,
    testEffect(() =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          rescanning: false,
          removing: null,
        });

        assert.equal(
          play.root.query(HtmlLocator.role("switch", { name: "Repositories" })),
          undefined,
        );
        assert.equal(
          play.root.query(HtmlLocator.role("button", { name: /^Turn on “Show repos” on/ })) !==
            undefined,
          management,
        );
        assert.equal(
          play.root.query(Locator.text("fleetfrog agent allow repositories")) !== undefined,
          !management,
        );
      }).pipe(
        Effect.provide([
          unconfirmedHub(
            Stream.make(
              live({
                ...fleet,
                machines: [
                  {
                    ...machine,
                    features: { ...machine.features, repositories: false },
                    allowsRepositories: false,
                    connection: {
                      _tag: "Online",
                      since: at,
                      capabilities: {
                        allowedTiers: management ? ["management"] : [],
                        permissions: { repositories: false },
                        policyReadable: true,
                        updatesItself: true,
                        settings: { revision: "current", hasSend: false, hasReceive: false },
                      },
                    },
                  },
                ],
              }),
            ),
            Stream.never,
          ),
          TestHost.layer(),
        ]),
      ),
    ),
  );
}

test(
  "enabling repositories keeps the link draft available while working copies load",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make(
        live({
          ...fleet,
          machines: [{ ...machine, features: { ...machine.features, repositories: false } }],
        }),
      );

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          rescanning: false,
          removing: null,
        });

        const address = HtmlLocator.role("textbox", { name: "Address" });
        yield* play.type(address, "https://example.org");
        const toggle = HtmlLocator.role("switch", { name: "Repositories" });
        yield* play.focus(toggle);
        yield* SubscriptionRef.set(state, live(fleet));
        yield* TestHost.settle;

        assert(play.root.query(HtmlLocator.role("textbox", { name: "Archive folder" })));
        assert.equal(play.root.query(address)?.props?.value, "https://example.org");
        yield* play.expect(toggle).toBeFocused();
        assert.equal(
          play.root.query(HtmlLocator.role("textbox", { name: "New repository folder" })),
          undefined,
        );
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state), Stream.never)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the machine tabs stay available while working copies load",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params: { machineId: machine.id }, search: { tab: "repos" } }),
        owner: null,
        rescanning: false,
        removing: null,
      });

      assert(play.root.query(HtmlLocator.role("link", { name: "Overview" })));
      assert(play.root.query(Locator.attr("data-loading", "pane")));
      assert.equal(
        play.root.query(HtmlLocator.role("link", { name: "Choose repository folders" })),
        undefined,
      );
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(fleet)), Stream.never))),
  ),
);

test(
  "an unconfirmed archive change keeps the draft and warns before retrying",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: settings(machine.id),
        owner: null,
        rescanning: false,
        removing: null,
      });

      const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
      yield* play.focus(folder);
      yield* play.type(folder, "~/Archive");
      yield* play.blur(folder);
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(play.root.query(Locator.text("Not saved.")), undefined);
      assert.equal(play.root.query(folder)?.props?.value, "~/Archive");
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test(
  "opening another machine during an archive save still creates the folder on the original machine",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* SubscriptionRef.set(state, live({ ...fleet, machines: [machine, offline] }));
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(FleetPage, {
          route: settings(machine.id),
          owner: null,
        });

        const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
        yield* play.focus(folder);
        yield* play.type(folder, "~/Archive");
        yield* play.blur(folder);
        const save = yield* takeRequest(sent, "SetArchiveFolder");
        play.root.setProps({ route: settings(offline.id), owner: null });
        yield* TestHost.settle;
        yield* write({ _tag: "Exit", clientId: 0, requestId: save.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.equal(yield* Queue.size(sent), 1);
        const create = yield* Queue.take(sent);
        assert.equal(create.tag, "CreateRepositoryFolder");
        assert.deepEqual(create.payload, { machineId: machine.id, path: "~/Archive" });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: create.id,
          exit: Exit.succeed({ _tag: "Created" as const }),
        });
        yield* TestHost.settle;
        assert.equal(play.root.query(folder)?.props?.value, "");
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "removal returns to the narrowed Fleet when the machine disappears before the reply",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const overview = AppRoute.Fleet({ search: { filters: ["offline"] } });

        const play = yield* HtmlPlay.make(FleetPage, { route: overview, owner: null });

        play.root.setProps({ route: settings(machine.id), owner: null });
        yield* TestHost.settle;

        yield* play.click(HtmlLocator.role("button", { name: "Remove machine…" }));
        yield* play.click(HtmlLocator.role("button", { name: "Remove machine" }));
        const remove = yield* takeRequest(sent, "RemoveMachine");
        yield* SubscriptionRef.set(state, live({ ...fleet, machines: [] }));
        yield* TestHost.settle;
        yield* write({ _tag: "Exit", clientId: 0, requestId: remove.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.equal(router.location().url, AppRoute.print(overview));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "opening a machine's Repos and returning to its overview keeps what its charts show",
  testEffect(() =>
    Effect.gen(function* () {
      const params = { machineId: machine.id };
      const charted = { metric: "memory", range: "week", measure: "tokens" } as const;
      const summary = AppRoute.Machine({ params, search: charted });
      const repos = AppRoute.Machine({ params, search: { ...charted, tab: "repos" } });
      const tab = (name: RegExp) => HtmlLocator.role("link", { name });

      const play = yield* HtmlPlay.make(MachinePage, {
        route: summary,
        owner: null,
        rescanning: false,
        removing: null,
      });

      assert.equal(play.root.get(tab(/^Repos/)).attrs?.href, AppRoute.print(repos));

      play.root.setProps({ route: repos, owner: null, rescanning: false, removing: null });
      yield* TestHost.settle;
      assert.equal(play.root.get(tab(/^Overview/)).attrs?.href, AppRoute.print(summary));
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test(
  "an unreadable policy needs repair before an older agent can update",
  testEffect(() =>
    Effect.gen(function* () {
      assert(machine.connection._tag === "Online");

      const broken = {
        ...machine,
        features: { repositories: false, sessions: false },
        connection: {
          ...machine.connection,
          capabilities: {
            ...machine.connection.capabilities,
            policyReadable: false,
            allowedTiers: [],
          },
        },
      };

      const play = yield* HtmlPlay.make(MachinePage, {
        route: settings(machine.id),
        owner: null,
        rescanning: false,
        removing: null,
      }).pipe(Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines: [broken] })))));

      yield* play.expect(Locator.text("Repair the policy")).toExist();
      assert.equal(play.root.query(Locator.text("Run fleetfrog update")), undefined);
    }),
  ),
);

test(
  "the machine Overview links to its containers while permission is granted",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make(live(fleet));

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: AppRoute.Machine({ params: { machineId: machine.id }, search: {} }),
          owner: null,
          rescanning: false,
          removing: null,
        });

        const link = HtmlLocator.role("link", { name: "Open Containers" });
        assert.equal(play.root.query(link), undefined);
        assert(machine.connection._tag === "Online");
        const connection = machine.connection;
        yield* SubscriptionRef.set(
          state,
          live({
            ...fleet,
            machines: [
              {
                ...machine,
                connection: {
                  ...connection,
                  capabilities: {
                    ...connection.capabilities,
                    reportsContainers: true,
                    allowedTiers: ["containers"],
                  },
                },
              },
            ],
          }),
        );
        yield* TestHost.settle;
        yield* play
          .expect(link)
          .toHaveAttribute("href", AppRoute.Containers.href({ search: { machine: machine.id } }));
        yield* SubscriptionRef.set(state, live(fleet));
        yield* TestHost.settle;
        assert.equal(play.root.query(link), undefined);
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state), Stream.never)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a server without features shows only what it has, even from an old link to its Repos",
  testEffect(() =>
    Effect.gen(function* () {
      const params = { machineId: machine.id };

      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params, search: { tab: "repos" } }),
        owner: "tester",
        rescanning: false,
        removing: null,
      });

      yield* play
        .expect(HtmlLocator.role("link", { name: "Overview" }))
        .toHaveAttribute("aria-current", "page");
      assert(play.root.query(Locator.text("Network")));
      const runbook = play.expect(HtmlLocator.role("link", { name: /^Runbook/ }));
      yield* runbook.toHaveAttribute("href", "https://wiki.example.test/pump");
      yield* runbook.toHaveAttribute("target", "_blank");
      assert.equal(play.root.query(HtmlLocator.role("link", { name: /^Repos/ })), undefined);
      assert.equal(play.root.query(HtmlLocator.role("button", { name: "Rescan" })), undefined);
      assert.deepEqual(play.root.all(HtmlLocator.role("heading")).map(Locator.textOf), [
        "studio",
        "CPU",
        "Recent actions",
        "System",
        "Tailscale",
        "FleetFrog agent",
        "Coding agents",
      ]);

      play.root.setProps({
        route: settings(machine.id),
        owner: "tester",
        rescanning: false,
        removing: null,
      });
      yield* TestHost.settle;
      assert(play.root.query(HtmlLocator.role("switch", { name: "Repositories" })));
      assert.equal(
        play.root.query(HtmlLocator.role("textbox", { name: "Archive folder" })),
        undefined,
      );
      assert(
        play.root.query(Locator.text("Allowed: Let the hub update FleetFrog", { exact: true })),
      );
    }).pipe(
      Effect.provide(
        unconfirmedHub(
          Stream.make(
            live({
              ...fleet,
              machines: [
                {
                  ...machine,
                  purpose: "network",
                  links: [{ name: "Runbook", address: "https://wiki.example.test/pump" }],
                  features: { repositories: false, sessions: false },
                  t3CodeVersion: "0.9.1",
                  tailscale: tailscaleDevice,
                },
              ],
            }),
          ),
          Stream.never,
        ),
      ),
    ),
  ),
);

test(
  "a machine that lets FleetFrog update T3 Code projects says so",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: settings(machine.id),
        owner: null,
        rescanning: false,
        removing: null,
      });

      assert(play.root.query(Locator.text("Allowed: Update T3 Code projects")));
    }).pipe(
      Effect.provide([
        unconfirmedHub(
          Stream.make(
            live({
              ...fleet,
              machines: [
                {
                  ...machine,
                  connection: {
                    _tag: "Online",
                    since: at,
                    capabilities: {
                      allowedTiers: [],
                      permissions: { "t3-projects": true },
                      policyReadable: true,
                      updatesItself: false,
                    },
                  },
                },
              ],
            }),
          ),
          Stream.never,
        ),
        TestHost.layer(),
      ]),
    ),
  ),
);

test(
  "turning a feature off saves it, and a refused change returns to the saved setting",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          rescanning: false,
          removing: null,
        });

        const sessions = HtmlLocator.role("switch", { name: "Agent sessions" });
        yield* play.click(sessions);
        const save = yield* Queue.take(sent);
        assert.equal(save.tag, "SetMachineFeature");
        assert.deepEqual(save.payload, {
          machineId: machine.id,
          feature: "sessions",
          enabled: false,
        });
        yield* play.expect(sessions).toHaveAttribute("aria-checked", "false");
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: save.id,
          exit: Exit.fail(new MachineNotFound({ machineId: machine.id })),
        });
        yield* play.expect(sessions).toHaveAttribute("aria-checked", "true");
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a connected Mac that can show the menu bar gets a switch for it, and other machines don't",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          rescanning: false,
          removing: null,
        });

        const menuBar = HtmlLocator.role("switch", { name: "Menu bar" });
        assert.equal(play.root.query(menuBar), undefined);

        const { connection } = machine;
        assert(connection._tag === "Online");
        yield* SubscriptionRef.set(
          state,
          live({
            ...fleet,
            machines: [
              {
                ...machine,
                connection: {
                  ...connection,
                  capabilities: { ...connection.capabilities, menuBarVisible: true },
                },
              },
            ],
          }),
        );
        yield* TestHost.settle;
        yield* play.expect(menuBar).toHaveAttribute("aria-checked", "true");

        yield* play.click(menuBar);
        const save = yield* Queue.take(sent);
        assert.equal(save.tag, "SetMenuBar");
        assert.deepEqual(save.payload, { machineId: machine.id, visible: false });

        yield* SubscriptionRef.set(state, live(fleet));
        yield* TestHost.settle;
        assert(play.root.query(Locator.text("Saving…")));
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: save.id,
          exit: Exit.fail(new MenuBarUnavailable()),
        });
        yield* TestHost.settle;
        assert.equal(play.root.query(menuBar), undefined);
        assert.equal(play.root.query(Locator.text("Saving…")), undefined);
        assert(play.root.query(Locator.text("This Mac didn't answer")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "turning repositories off during an archive save reports the switch, not the hidden folder",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          rescanning: false,
          removing: null,
        });

        const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
        yield* play.focus(folder);
        yield* play.type(folder, "~/Archive");
        yield* play.blur(folder);
        assert.equal((yield* Queue.take(sent)).tag, "SetArchiveFolder");
        assert(play.root.query(Locator.text("Saving…")));

        yield* play.click(HtmlLocator.role("switch", { name: "Repositories" }));
        const save = yield* Queue.take(sent);
        assert.equal(save.tag, "SetMachineFeature");
        yield* SubscriptionRef.set(
          state,
          live({
            ...fleet,
            machines: [{ ...machine, features: { ...machine.features, repositories: false } }],
          }),
        );
        yield* TestHost.settle;
        yield* write({ _tag: "Exit", clientId: 0, requestId: save.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.equal(play.root.query(folder), undefined);
        assert.equal(play.root.query(Locator.text("Saving…")), undefined);
        assert(play.root.query(Locator.text("Saved")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a switch that saves replaces the message from a folder that didn't",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          rescanning: false,
          removing: null,
        });

        const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
        yield* play.focus(folder);
        yield* play.type(folder, "~/Archive");
        yield* play.blur(folder);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: (yield* Queue.take(sent)).id,
          exit: Exit.fail(new MachineNotFound({ machineId: machine.id })),
        });
        yield* TestHost.settle;
        assert(play.root.query(Locator.text("Not saved")));

        yield* play.click(HtmlLocator.role("switch", { name: "Agent sessions" }));
        const save = yield* Queue.take(sent);
        assert.equal(save.tag, "SetMachineFeature");
        yield* write({ _tag: "Exit", clientId: 0, requestId: save.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.equal(play.root.query(Locator.text("Not saved")), undefined);
        assert(play.root.query(Locator.text("Saved")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { answer, shown } of [
  { answer: Exit.void, shown: "Rescan requested" },
  {
    answer: Exit.fail(new MachineNotFound({ machineId: machine.id })),
    shown: "Couldn't start a rescan.",
  },
]) {
  test(
    `asking for a rescan answers "${shown}" beside the page`,
    testEffect(() =>
      Effect.gen(function* () {
        const { sent, write, hub } = yield* controlledHub;

        yield* Effect.gen(function* () {
          const play = yield* playWithToasts((h) =>
            FleetPage(h, {
              props: {
                route: AppRoute.Machine({ params: { machineId: machine.id } }),
                owner: null,
              },
            }),
          );

          yield* play.click(HtmlLocator.role("button", { name: "Rescan" }));
          const request = yield* takeRequest(sent, "Refresh");
          yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: answer });
          yield* TestHost.settle;
          assert(play.root.query(Locator.text(shown)));
        }).pipe(Effect.provide(hub));
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a machine moves to a group at once, and goes back with an explanation if the hub refuses",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* SubscriptionRef.set(state, live({ ...fleet, groups: [homelab] }));

      yield* Effect.gen(function* () {
        const play = yield* playWithToasts((h) =>
          FleetPage(h, {
            props: {
              route: AppRoute.Machine({ params: { machineId: machine.id } }),
              owner: null,
            },
          }),
        );

        const row = HtmlLocator.role("link", { name: "studio" });
        const inHomelab = Locator.inside(Locator.attr("data-sortable-list", homelab.id), row);

        yield* play.focus(row);
        yield* play.press("ContextMenu");
        yield* play.focus(HtmlLocator.role("menuitem", { name: "Move to group" }));
        yield* play.press("ArrowRight");
        yield* play.click(HtmlLocator.role("menuitemradio", { name: homelab.name }));
        yield* play.expect(inHomelab).toBeFocused();

        const { id } = yield* takeRequest(sent, "SetMachineGroup");

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: id,
          exit: Exit.fail(new MachineNotFound({ machineId: machine.id })),
        });

        yield* TestHost.settle;
        yield* play.expect(inHomelab).toBeAbsent();
        yield* play.expect(row).toBeFocused();
        assert(play.root.query(Locator.text("Couldn't move studio")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "moving a machine out of the group a search found it by leaves the focus on the search",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state } = yield* controlledHub;

      yield* SubscriptionRef.set(
        state,
        live({ ...fleet, groups: [homelab], machines: [{ ...machine, groupId: homelab.id }] }),
      );

      yield* Effect.gen(function* () {
        const play = yield* playWithToasts((h) =>
          FleetPage(h, {
            props: {
              route: AppRoute.Machine({ params: { machineId: machine.id } }),
              owner: null,
            },
          }),
        );

        const row = HtmlLocator.role("link", { name: "studio" });
        const search = HtmlLocator.role("searchbox", { name: "Search machines" });

        yield* play.type(search, homelab.name);
        yield* play.focus(row);
        yield* play.press("ContextMenu");
        yield* play.focus(HtmlLocator.role("menuitem", { name: "Move to group" }));
        yield* play.press("ArrowRight");
        yield* play.click(HtmlLocator.role("menuitemradio", { name: "No group" }));
        yield* play.expect(search).toBeFocused();
        assert(!play.root.query(row));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "going back from a machine's removal leaves it behind",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state } = yield* controlledHub;
      yield* SubscriptionRef.set(state, live({ ...fleet, machines: [machine, offline] }));

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(FleetPage, { route: settings(machine.id), owner: null });
        const removal = HtmlLocator.role("dialog", { name: /^Remove/ });

        yield* play.click(HtmlLocator.role("button", { name: "Remove machine…" }));
        yield* play.expect(removal).toExist();
        play.root.setProps({ route: AppRoute.Fleet(), owner: null });
        yield* TestHost.settle;
        play.root.setProps({ route: settings(offline.id), owner: null });
        yield* TestHost.settle;
        assert(!play.root.query(removal));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Overview counts a pool once and shows zero running processes even without session collection",
  testEffect(() =>
    Effect.gen(function* () {
      const pool = {
        name: "vg/store",
        holdsHome: false,
        totalBytes: 500e9,
        freeBytes: 450e9,
        purgeableBytes: 0,
      };

      const home = {
        name: "/home",
        holdsHome: true,
        totalBytes: 50e9,
        freeBytes: 2e9,
        purgeableBytes: 0,
        thinPool: pool.name,
      };

      const server = {
        ...machine,
        features: { repositories: false, sessions: false },
        codingAgents: [],
        usage: {
          cpuUsedShare: null,
          memoryUsedBytes: null,
          disks: [home, pool],
          loadAverage: [0, 0, 0] as const,
          sampledAt: machine.pairedAt,
          runningCodingAgents: 0,
        },
      };

      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params: { machineId: machine.id } }),
        owner: null,
        rescanning: false,
        removing: null,
      }).pipe(Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines: [server] })))));

      assert(play.root.query(Locator.text("500 GB", { exact: true })));
      yield* play.expect(Locator.text("Running processes")).toExist();
    }),
  ),
);

test(
  "coding agents that aren't known yet say why, and never that none are installed",
  testEffect(() =>
    Effect.gen(function* () {
      const old = { ...machine, t3CodeVersion: "0.9.1", codingAgents: null };
      const current = { ...machine.info, agentVersion: fleet.hubVersion };

      const reporting = {
        ...machine,
        usage: {
          cpuUsedShare: null,
          memoryUsedBytes: null,
          disks: [],
          loadAverage: [0, 0, 0] as const,
          sampledAt: machine.pairedAt,
          runningCodingAgents: 0,
        },
        codingAgents: HistoryTool.literals.map((tool) =>
          tool === "kimi-code"
            ? CodingAgentProgram.cases.Installed.make({ tool, version: null })
            : CodingAgentProgram.cases.NotInstalled.make({ tool }),
        ),
      };

      const state = yield* SubscriptionRef.make(live({ ...fleet, machines: [old] }));

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: AppRoute.Machine({ params: { machineId: machine.id } }),
          owner: null,
          rescanning: false,
          removing: null,
        });

        yield* play.expect(Locator.text("Update the FleetFrog agent to see the rest")).toExist();
        assert.equal(play.root.query(Locator.text("Not installed")), undefined);

        yield* SubscriptionRef.set(
          state,
          live({ ...fleet, machines: [{ ...machine, info: current, codingAgents: null }] }),
        );
        yield* play.expect(Locator.text("Waiting for the FleetFrog agent’s first check")).toExist();
        assert.equal(play.root.query(Locator.text("Not installed")), undefined);

        assert.equal(play.root.query(Locator.text("Running processes")), undefined);
        yield* SubscriptionRef.set(state, live({ ...fleet, machines: [reporting] }));
        yield* play.expect(Locator.text("Running processes")).toExist();
        yield* play.expect(Locator.text("Installed, version unknown")).toExist();
        yield* play.expect(Locator.text("Claude, Codex, OpenCode")).toExist();
        yield* SubscriptionRef.set(
          state,
          live({ ...fleet, machines: [{ ...reporting, connection: offline.connection }] }),
        );
        yield* play.expect(Locator.text("Running processes")).toBeAbsent();

        const quiet = {
          ...machine,
          connection: offline.connection,
          features: { repositories: false, sessions: false },
          codingAgents: [],
        };

        yield* SubscriptionRef.set(state, live({ ...fleet, machines: [quiet] }));
        yield* play.expect(Locator.text("Coding agents")).toBeAbsent();
        yield* play.expect(HtmlLocator.role("button", { name: "Compare tool versions" })).toExist();
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state))));
    }),
  ),
);

test(
  "opening Disk on an agent without measurement support explains how to update",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params: { machineId: machine.id }, search: { tab: "disk" } }),
        owner: null,
        rescanning: false,
        removing: null,
      });

      assert.equal(
        Locator.textOf(play.root.get(HtmlLocator.role("alert"))),
        "Update the agent before measuring this disk.",
      );
      yield* play
        .expect(HtmlLocator.role("link", { name: "Open machine settings" }))
        .toHaveAttribute("href", AppRoute.print(settings(machine.id)));
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(fleet)), Stream.never))),
  ),
);

test(
  "when settings have no agent update, the Disk notice links to the update guide",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params: { machineId: machine.id }, search: { tab: "disk" } }),
        owner: null,
        rescanning: false,
        removing: null,
      });

      const guide = play.root.get(
        HtmlLocator.role("link", { name: "How to update (opens in a new tab)" }),
      );

      assert.match(String(guide.attrs?.href), /fleet\.md#update-an-agent$/);
    }).pipe(
      Effect.provide(
        unconfirmedHub(
          Stream.make(live({ ...fleet, hubVersion: machine.info.agentVersion })),
          Stream.never,
        ),
      ),
    ),
  ),
);

for (const connection of [statsOnly.connection, offline.connection]) {
  test(
    `a machine that only reports stats offers nothing its agent can't do while ${connection._tag}`,
    testEffect(() =>
      Effect.gen(function* () {
        const page = (tab?: "settings" | "disk") =>
          HtmlPlay.make(MachinePage, {
            route: AppRoute.Machine({
              params: { machineId: statsOnly.id },
              search: tab === undefined ? {} : { tab },
            }),
            owner: "kit",
            rescanning: false,
            removing: null,
          }).pipe(Effect.map(({ root }) => root));

        const overview = yield* page();

        for (const missing of ["Repos", "Disk", "Files"]) {
          assert.equal(overview.query(HtmlLocator.role("link", { name: missing })), undefined);
        }

        assert.equal(overview.query(Locator.text("Recent actions")), undefined);
        assert.equal(overview.query(Locator.text("Compare tool versions")), undefined);
        assert.equal(overview.query(Locator.text("Load average")), undefined);

        const disk = yield* page("disk");
        assert.equal(
          disk.query(Locator.text("Update the agent before measuring this disk.")),
          undefined,
        );

        const configured = yield* page("settings");

        for (const missing of ["Features", "File transfers", "What the hub can do"]) {
          assert.equal(configured.query(Locator.text(missing)), undefined);
        }

        assert.equal(configured.query(HtmlLocator.role("button", { name: /Update/ })), undefined);
        assert(configured.query(Locator.text("Agent version")));
        assert(configured.query(HtmlLocator.role("link", { name: "Pair again" })));
      }).pipe(
        Effect.provide(
          unconfirmedHub(
            Stream.make(live({ ...fleet, machines: [{ ...statsOnly, connection }] })),
            Stream.never,
          ),
        ),
      ),
    ),
  );
}
