import { Effect, Queue, Exit, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { MachineNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetPage } from "./FleetPage.ts";
import { MachineHeader } from "./MachineHeader.ts";
import { MachinePage } from "./MachinePage.ts";
import {
  machine,
  offline,
  live,
  fleet,
  controlledHub,
  unconfirmedHub,
  unconfirmed,
  takeRequest,
  tailscaleDevice,
} from "./testFleet.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const settings = (machineId: MachineId) =>
  AppRoute.Machine({ params: { machineId }, search: { tab: "settings" } });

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
          overview: AppRoute.Fleet(),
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
        overview: AppRoute.Fleet(),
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
        overview: AppRoute.Fleet(),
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

        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          overview,
        });

        yield* play.click(HtmlLocator.role("button", { name: "Remove machine…" }));
        yield* play.click(HtmlLocator.role("button", { name: "Remove machine" }));
        const remove = yield* Queue.take(sent);
        assert.equal(remove.tag, "RemoveMachine");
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
        overview: AppRoute.Fleet(),
      });

      assert.equal(play.root.get(tab(/^Repos/)).attrs?.href, AppRoute.print(repos));

      play.root.setProps({ route: repos, owner: null, overview: AppRoute.Fleet() });
      yield* TestHost.settle;
      assert.equal(play.root.get(tab(/^Overview/)).attrs?.href, AppRoute.print(summary));
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test(
  "a server without features shows only what it has, even from an old link to its Repos",
  testEffect(() =>
    Effect.gen(function* () {
      const params = { machineId: machine.id };
      const overview = AppRoute.Fleet();

      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params, search: { tab: "repos" } }),
        owner: "tester",
        overview,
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
        "System",
        "Tailscale",
        "FleetFrog agent",
        "Coding agents",
      ]);

      play.root.setProps({ route: settings(machine.id), owner: "tester", overview });
      yield* TestHost.settle;
      assert(play.root.query(HtmlLocator.role("switch", { name: "Repositories" })));
      assert.equal(
        play.root.query(HtmlLocator.role("textbox", { name: "Archive folder" })),
        undefined,
      );
      assert(play.root.query(Locator.text("Agent updates allowed", { exact: true })));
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
  "turning a feature off saves it, and a refused change returns to the saved setting",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          overview: AppRoute.Fleet(),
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
  "turning repositories off during an archive save reports the switch, not the hidden folder",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, {
          route: settings(machine.id),
          owner: null,
          overview: AppRoute.Fleet(),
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
          overview: AppRoute.Fleet(),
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
          const play = yield* playWithToasts((h) => MachineHeader(h, { props: { machine } }));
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
  "coding agents that aren't known yet say why, and never that none are installed",
  testEffect(() =>
    Effect.gen(function* () {
      const old = { ...machine, t3CodeVersion: "0.9.1", codingAgents: null };
      const current = { ...machine.info, agentVersion: fleet.hubVersion };

      const reporting = {
        ...machine,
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
          overview: AppRoute.Fleet(),
        });

        yield* play.expect(Locator.text("Update the FleetFrog agent to see the rest")).toExist();
        assert.equal(play.root.query(Locator.text("Not installed")), undefined);

        yield* SubscriptionRef.set(
          state,
          live({ ...fleet, machines: [{ ...machine, info: current, codingAgents: null }] }),
        );
        yield* play.expect(Locator.text("Waiting for the FleetFrog agent’s first check")).toExist();
        assert.equal(play.root.query(Locator.text("Not installed")), undefined);

        yield* SubscriptionRef.set(state, live({ ...fleet, machines: [reporting] }));
        yield* play.expect(Locator.text("Installed, version unknown")).toExist();
        yield* play.expect(Locator.text("Claude Code, Codex, OpenCode")).toExist();
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state))));
    }),
  ),
);
