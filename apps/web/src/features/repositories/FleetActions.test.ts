import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Hub, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { CurrentSession, type SessionState } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { MachineNotFound, NothingToRun } from "@fleetfrog/protocol/dashboard/rpcs";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkoutWith, fleet, machine, mainGit, repository } from "../actions/testActionTargets.ts";
import { FleetActions } from "./FleetActions.ts";

import type { RepositoryMachine } from "./repositoryFleet.ts";

const fleetTrigger = HtmlLocator.role("button", { name: "Fleet actions" });
const onlineMachineTrigger = HtmlLocator.role("button", { name: "studio, online" });
const offlineMachineTrigger = HtmlLocator.role("button", { name: "studio, offline" });
const fetch = HtmlLocator.role("button", { name: "Fetch every repository" });
const pull = HtmlLocator.role("button", { name: "Pull every checkout" });
const settings = HtmlLocator.role("link", { name: "Machine settings" });
const dialog = HtmlLocator.role("dialog");
const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");

function signedIn(role: "admin" | "user"): SessionState {
  return {
    _tag: "SignedIn",
    methods: { passwords: true, provider: null, tailscale: null },
    user: { ...admin, role },
    preferences: defaultPreferences,
    repositoryLayout: unsavedRepositoryLayout,
  };
}

function layer(session: SessionState, hub?: Pick<Hub["Service"], "request" | "write">) {
  return Layer.mergeAll(
    CurrentSession.toLayer(() => Stream.make(session).pipe(Stream.concat(Stream.never))),
    Layer.mock(Hub, hub ?? {}),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

const pullableGit = {
  ...mainGit,
  head: {
    _tag: "Branch",
    name: "main",
    upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
  },
} as const;

const pullableFleet = {
  ...fleet,
  repositories: [
    {
      ...repository,
      checkouts: [{ machineId: machine.id, checkout: checkoutWith(pullableGit) }],
    },
  ],
};

const offlineMachine: RepositoryMachine = {
  ...machine,
  connection: { _tag: "Offline", lastSeenAt: null },
};

const offlineFleet = { ...fleet, machines: [offlineMachine] };

test(
  "an empty fleet inventory still offers GitHub cloning and returns focus on cancel",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetActions, {
        fleet: { ...fleet, repositories: [] },
        machine: null,
        live: true,
      });

      yield* play.click(fleetTrigger);
      yield* play.click(HtmlLocator.role("button", { name: "Clone from GitHub" }));
      assert(play.root.query(HtmlLocator.role("textbox", { name: "GitHub repository" })));
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      yield* play.expect(fleetTrigger).toBeFocused();
    }).pipe(Effect.provide(layer(signedIn("user")))),
  ),
);

test(
  "the fleet menu keeps focus on its trigger and Escape closes it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine: null,
        live: true,
      });

      yield* play.click(fleetTrigger);
      yield* play.expect(fleetTrigger).toBeFocused();
      yield* play.expect(fetch).toExist();
      yield* play.expect(pull).toExist();
      yield* play.expect(HtmlLocator.role("button", { name: "Rescan every machine" })).toExist();

      const { host } = yield* TestHost.TestHost;

      const menu = host
        .mounts()
        .find(({ mount }) => isMatch(mount.args, { open: true, initialFocus: false }));

      assert(menu);
      menu.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      yield* play.expect(fetch).toBeAbsent();
      yield* play.expect(fleetTrigger).toBeFocused();

      yield* play.click(fleetTrigger);
      yield* play.click(fleetTrigger);
      yield* play.expect(fetch).toBeAbsent();
    }).pipe(Effect.provide(layer(signedIn("admin")))),
  ),
);

test(
  "an admin can open machine settings from the machine menu",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"))));

      yield* play.click(onlineMachineTrigger);
      yield* play.expect(settings).toExist();
      assert.equal(
        play.root.get(settings).attrs?.href,
        AppRoute.Machine.href({ params: { machineId: machine.id }, search: { tab: "settings" } }),
      );
      yield* play.expect(HtmlLocator.role("button", { name: "Rescan now" })).toExist();
      yield* play.expect(fetch).toExist();
      yield* play.expect(pull).toExist();
    }),
  ),
);

test(
  "a duplicate machine's column number stays visible and in its menu button name",
  testEffect(() =>
    Effect.gen(function* () {
      for (const extra of [{}, { heading: "#2" }]) {
        const play = yield* HtmlPlay.make(FleetActions, {
          fleet,
          machine,
          live: true,
          columnName: "studio #2",
          ...extra,
        }).pipe(Effect.provide(layer(signedIn("user"))));

        const button = HtmlLocator.role("button", { name: "studio #2, online" });

        assert(play.root.query(button));
        yield* play.expect(button).toHaveText(/#2/u);
      }
    }),
  ),
);

test(
  "a user does not see machine settings in the machine menu",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine,
        heading: "#2",
        live: true,
      }).pipe(Effect.provide(layer(signedIn("user"))));

      yield* play.click(HtmlLocator.role("button", { name: "studio, online, #2" }));
      yield* play.expect(settings).toBeAbsent();
      assert.equal(play.root.query(settings), undefined);
      yield* play.expect(fetch).toExist();
      yield* play.expect(pull).toExist();
      assert(play.root.query(fetch));
    }),
  ),
);

test(
  "a fleet fetch requests all machines, reports a refusal and closes on success",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine: null,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"), hub)));

      yield* play.click(fleetTrigger);
      yield* play.click(fetch);
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: { _tag: "Fetch", scope: { _tag: "All" } },
      });

      const starting = HtmlLocator.role("button", { name: "Starting…" });
      yield* play.expect(starting).toExist();
      assert.equal(play.root.get(starting).attrs?.["aria-disabled"], "true");
      assert.equal(
        play.root.get(HtmlLocator.role("button", { name: "Rescan every machine" })).attrs?.[
          "aria-disabled"
        ],
        "true",
      );

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new NothingToRun({})),
      });
      yield* play
        .expect(
          Locator.text(
            "There's nothing to run. The checkouts may have moved since the last scan.",
            { exact: true },
          ),
        )
        .toExist();

      yield* play.click(fetch);
      const retry = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* play.expect(fetch).toBeAbsent();
      yield* play.expect(fleetTrigger).toBeFocused();
    }),
  ),
);

test(
  "a machine fetch requests only that machine and closes on success",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"), hub)));

      yield* play.click(onlineMachineTrigger);
      yield* play.click(fetch);
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: { _tag: "Fetch", scope: { _tag: "Machine", machineId: machine.id } },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* play.expect(fetch).toBeAbsent();
      yield* play.expect(onlineMachineTrigger).toBeFocused();
    }),
  ),
);

test(
  "pull opens the dialog and returns focus to the trigger when dismissed",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetActions, {
        fleet: pullableFleet,
        machine: null,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"))));

      yield* play.click(fleetTrigger);
      yield* play.click(pull);
      assert(play.root.query(Locator.text("Pull 1 checkout on 1 machine?")));
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      yield* play.expect(dialog).toBeAbsent();
      assert.equal(play.root.query(dialog), undefined);
      yield* play.expect(fleetTrigger).toBeFocused();

      yield* play.click(fleetTrigger);
      yield* play.click(pull);
      yield* play.expect(dialog).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Close" }));
      yield* play.expect(dialog).toBeAbsent();
      assert.equal(play.root.query(dialog), undefined);
      yield* play.expect(fleetTrigger).toBeFocused();
    }).pipe(Effect.provide(layer(signedIn("admin")))),
  ),
);

test(
  "a machine pull requests its scope and returns focus after the hub accepts it",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, {
        fleet: pullableFleet,
        machine,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"), hub)));

      yield* play.click(onlineMachineTrigger);
      yield* play.click(pull);
      yield* play.expect(Locator.text("Pull 1 checkout on 1 machine?")).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Pull 1 checkout" }));
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: {
          _tag: "Pull",
          scope: { _tag: "Machine", machineId: machine.id },
          targets: [
            {
              machineId: machine.id,
              repositoryKey: repository.key,
              path: "/home/dev/Projects/shop",
            },
          ],
        },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(onlineMachineTrigger).toBeFocused();
    }),
  ),
);

test(
  "the fleet rescan writes through the hub and reports a refusal before closing on success",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine: null,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"), hub)));

      yield* play.click(fleetTrigger);
      const rescan = HtmlLocator.role("button", { name: "Rescan every machine" });
      yield* play.click(rescan);
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "Refresh");
      assert.deepEqual(sent.payload, { target: { _tag: "All" } });

      const requesting = HtmlLocator.role("button", { name: "Requesting rescan…" });
      yield* play.expect(requesting).toExist();
      assert.equal(play.root.get(requesting).attrs?.["aria-disabled"], "true");
      assert.equal(play.root.get(fetch).attrs?.["aria-disabled"], "true");

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new MachineNotFound({ machineId: machine.id })),
      });
      yield* play
        .expect(
          Locator.text("That machine is no longer paired.", {
            exact: true,
          }),
        )
        .toExist();

      yield* play.click(rescan);
      const retry = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed(undefined),
      });
      yield* play.expect(rescan).toBeAbsent();
      yield* play.expect(fleetTrigger).toBeFocused();
    }),
  ),
);

test(
  "a machine rescan requests only that machine and closes on success",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, {
        fleet,
        machine,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"), hub)));

      yield* play.click(onlineMachineTrigger);
      const rescan = HtmlLocator.role("button", { name: "Rescan now" });
      yield* play.click(rescan);
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "Refresh");
      assert.deepEqual(sent.payload, { target: { _tag: "Machine", machineId: machine.id } });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed(undefined),
      });
      yield* play.expect(rescan).toBeAbsent();
      yield* play.expect(onlineMachineTrigger).toBeFocused();
    }),
  ),
);

test(
  "offline and disconnected states disable the actions that cannot run",
  testEffect(() =>
    Effect.gen(function* () {
      const disconnected = yield* HtmlPlay.make(FleetActions, {
        fleet: pullableFleet,
        machine: null,
        live: false,
      }).pipe(Effect.provide(layer(signedIn("admin"))));

      yield* disconnected.click(fleetTrigger);
      assert.equal(disconnected.root.get(fetch).attrs?.disabled, "");
      assert.equal(disconnected.root.get(pull).attrs?.disabled, "");
      assert.equal(
        disconnected.root.get(HtmlLocator.role("button", { name: "Rescan every machine" })).attrs
          ?.disabled,
        "",
      );
      yield* disconnected.expect(fetch).toBeDisabled();
      yield* disconnected.expect(pull).toBeDisabled();
      yield* disconnected
        .expect(HtmlLocator.role("button", { name: "Rescan every machine" }))
        .toBeDisabled();

      const offline = yield* HtmlPlay.make(FleetActions, {
        fleet: offlineFleet,
        machine: offlineMachine,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"))));

      yield* offline.click(offlineMachineTrigger);
      assert.equal(offline.root.get(fetch).attrs?.disabled, "");
      assert.equal(offline.root.get(pull).attrs?.disabled, "");
      assert.equal(
        offline.root.get(HtmlLocator.role("button", { name: "Rescan now" })).attrs?.disabled,
        "",
      );
      yield* offline.expect(fetch).toBeDisabled();
      yield* offline.expect(pull).toBeDisabled();
      yield* offline.expect(HtmlLocator.role("button", { name: "Rescan now" })).toBeDisabled();
      yield* offline.expect(settings).toExist();
      assert(offline.root.query(settings));

      const fleetOffline = yield* HtmlPlay.make(FleetActions, {
        fleet: { ...pullableFleet, machines: [offlineMachine] },
        machine: null,
        live: true,
      }).pipe(Effect.provide(layer(signedIn("admin"))));

      yield* fleetOffline.click(fleetTrigger);
      assert.equal(fleetOffline.root.get(fetch).attrs?.disabled, "");
      assert.equal(fleetOffline.root.get(pull).attrs?.disabled, "");
      assert.equal(
        fleetOffline.root.get(HtmlLocator.role("button", { name: "Rescan every machine" })).attrs
          ?.disabled,
        undefined,
      );
      yield* fleetOffline.expect(fetch).toBeDisabled();
      yield* fleetOffline.expect(pull).toBeDisabled();
      yield* fleetOffline
        .expect(HtmlLocator.role("button", { name: "Rescan every machine" }))
        .toBeDisabled(false);
    }),
  ),
);

test(
  "an unconfirmed rescan does not claim the request failed to start",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, { fleet, machine, live: true }).pipe(
        Effect.provide(layer(signedIn("admin"), hub)),
      );

      yield* play.click(onlineMachineTrigger);
      yield* play.click(HtmlLocator.role("button", { name: "Rescan now" }));
      const sent = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play
        .expect(Locator.text(new HubRequestUnconfirmed().message, { exact: true }))
        .toExist();
      assert.equal(yield* Queue.size(requests), 0);
    }),
  ),
);

test(
  "a rescan response leaves focus alone after dismissal",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(FleetActions, { fleet, machine: null, live: true }).pipe(
        Effect.provide(layer(signedIn("admin"), hub)),
      );

      yield* play.click(fleetTrigger);
      yield* play.click(HtmlLocator.role("button", { name: "Rescan every machine" }));
      const request = yield* Queue.take(requests);
      assert.equal(request.tag, "Refresh");
      yield* play.click(fleetTrigger);
      yield* play.blur(fleetTrigger);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed(undefined),
      });
      yield* play.expect(fleetTrigger).toBeFocused(false);
    }),
  ),
);

for (const [action, item, exit] of [
  ["fetch", fetch, Exit.fail(new NothingToRun())],
  [
    "rescan",
    HtmlLocator.role("button", { name: "Rescan now" }),
    Exit.fail(new MachineNotFound({ machineId: machine.id })),
  ],
] as const) {
  test(
    `a refused ${action} is reported to someone who has closed the menu`,
    testEffect(() =>
      Effect.gen(function* () {
        const { hub, requests, write } = yield* testDashboard;
        const refusal = noticeSaying(`Couldn't ${action}`);

        const play = yield* playWithToasts((h) =>
          FleetActions(h, { props: { fleet, machine, live: true } }),
        ).pipe(Effect.provide(layer(signedIn("admin"), hub)));

        yield* play.click(onlineMachineTrigger);
        yield* play.click(item);
        yield* play.click(onlineMachineTrigger);
        const { id: requestId } = yield* Queue.take(requests);
        yield* play.expect(refusal).toBeAbsent();
        yield* write({ _tag: "Exit", clientId: 0, requestId, exit });
        yield* play.expect(refusal).toExist();

        yield* play.click(onlineMachineTrigger);
        yield* play.click(item);
        yield* play.expect(refusal).toBeAbsent();
        assert.equal(play.root.query(refusal), undefined);
      }),
    ),
  );
}
