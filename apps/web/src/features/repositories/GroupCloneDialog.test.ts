import { Effect, Exit, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { NoCloneSource } from "@fleetfrog/protocol/dashboard/rpcs";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionEvents } from "../actions/ActionForm.ts";
import {
  checkoutWith,
  fleet as studioFleet,
  machine as studio,
  mainGit,
} from "../actions/testActionTargets.ts";
import { GroupCloneDialog } from "./GroupCloneDialog.ts";
import { MachineClones } from "./MachineClones.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryFleet, RepositoryMachine } from "./repositoryFleet.ts";

function repositoryAt(name: string, path: string): Repository {
  return {
    key: RepositoryKey.make(`remote:github.com/acme/${name}`),
    identity: { _tag: "Remote", host: "github.com", path: `acme/${name}` },
    name,
    label: name,
    checkouts: [
      {
        machineId: studio.id,
        checkout: {
          ...checkoutWith(mainGit, path),
          identity: { _tag: "Remote", host: "github.com", path: `acme/${name}` },
          directoryName: name,
          originUrl: `https://github.com/acme/${name}.git`,
        },
      },
    ],
  };
}

const shop = repositoryAt("shop", "/work/shop");
const docs = repositoryAt("docs", "/work/docs");
const repositories = [shop, docs];

const mini: RepositoryMachine = {
  ...studio,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  customName: "mini",
};

const laptop: RepositoryMachine = {
  ...studio,
  id: MachineId.make("cccccccc-0000-4000-8000-000000000000"),
  customName: "laptop",
  discoveryRoots: [{ path: "/code", status: "Folder" }],
};

const offline: RepositoryMachine = {
  ...mini,
  id: MachineId.make("dddddddd-0000-4000-8000-000000000000"),
  customName: "offline",
  connection: { _tag: "Offline", lastSeenAt: null },
};

function fleetOf(...machines: ReadonlyArray<RepositoryMachine>): RepositoryFleet {
  return { ...studioFleet, machines, repositories };
}

function propsFor(fleet: RepositoryFleet) {
  return { fleet, groupName: "Tools", repositories };
}

const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");
const machineRadio = (name: RegExp) => HtmlLocator.role("radio", { name });
const repositoryCheckbox = (name: string) => HtmlLocator.role("checkbox", { name });
const destination = (key: string) => Locator.attr("id", `destination-${key}`);
const changeFolder = HtmlLocator.role("button", { name: "Change folder" });

const hostLayer = (hub: Pick<Hub["Service"], "request" | "write">) =>
  Layer.mock(Hub, hub).pipe(Layer.provideMerge(TestHost.layer()));

test("machine choice defaults to the first available machine and forwards child events", () => {
  const scene = HtmlScene.start(GroupCloneDialog, propsFor(fleetOf(studio, mini, laptop, offline)));

  assert.equal(HtmlLocator.checked(scene.get(machineRadio(/mini/))), true);
  assert.equal(scene.get(machineRadio(/mini/)).attrs?.disabled, undefined);
  assert.equal(scene.get(machineRadio(/laptop/)).attrs?.disabled, undefined);
  assert.equal(scene.get(machineRadio(/studio/)).attrs?.disabled, "");
  assert.equal(scene.get(machineRadio(/offline/)).attrs?.disabled, "");
  assert(scene.query(Locator.text("Has all of them")));
  assert.equal(scene.all(Locator.text("2 missing")).length, 2);

  scene
    .click(machineRadio(/laptop/))
    .childEmit(MachineClones, laptop.id, ActionEvents.Closed())
    .emitted(ActionEvents.Closed());

  assert.equal(HtmlLocator.checked(scene.get(machineRadio(/laptop/))), true);
  assert.equal(HtmlLocator.checked(scene.get(machineRadio(/mini/))), false);
});

test("group clone says when every machine has the group repositories and closes", () => {
  const scene = HtmlScene.start(GroupCloneDialog, propsFor(fleetOf(studio)));

  assert(scene.query(Locator.text("Every paired machine already has these repositories.")));
  assert.equal(scene.query(machineRadio(/studio/)), undefined);

  scene.click(Locator.text("Close", { exact: true })).emitted(ActionEvents.Closed());
});

test("group clone offers only Cancel when no machine can take the repositories", () => {
  const scene = HtmlScene.start(GroupCloneDialog, propsFor(fleetOf(studio, offline)));

  assert.equal(scene.get(machineRadio(/offline/)).attrs?.disabled, "");
  assert.equal(scene.query(HtmlLocator.role("button", { name: /^Clone/ })), undefined);

  scene.click(HtmlLocator.role("button", { name: "Cancel" })).emitted(ActionEvents.Closed());
});

test(
  "choosing another machine resets its keyed child and reports the started batch",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      return yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(
          GroupCloneDialog,
          propsFor(fleetOf(studio, mini, laptop)),
        );

        assert.equal(HtmlLocator.checked(play.root.get(machineRadio(/mini/))), true);

        yield* play.click(repositoryCheckbox("docs"));
        yield* play.click(changeFolder);
        yield* play.expect(destination(shop.key)).toBeFocused();
        yield* play.type(destination(shop.key), "copy");
        assert.equal(HtmlLocator.value(play.root.get(destination(shop.key))), "copy");

        yield* play.click(machineRadio(/laptop/));
        yield* play.expect(Locator.attr("id", `destination-${shop.key}`)).toBeAbsent();
        yield* play.expect(Locator.text("/code/shop")).toExist();
        yield* play.expect(Locator.text("/work/copy")).toBeAbsent();
        assert.equal(HtmlLocator.checked(play.root.get(repositoryCheckbox("docs"))), true);

        yield* play.click(HtmlLocator.role("button", { name: "Clone 2 repositories" }));
        yield* play.expect(HtmlLocator.role("button", { name: "Starting…" })).toBeDisabled();
        yield* play.expect(machineRadio(/mini/)).toBeDisabled();

        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "StartBatch");
        assert.deepEqual(sent.payload, {
          request: {
            _tag: "CloneRepositories",
            groupName: "Tools",
            clones: [
              { repositoryKey: shop.key, machineId: laptop.id, destination: "/code/shop" },
              { repositoryKey: docs.key, machineId: laptop.id, destination: "/code/docs" },
            ],
          },
        });

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: sent.id,
          exit: Exit.succeed({ batchId }),
        });
        yield* TestHost.settle;

        assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
        yield* play
          .expect(HtmlLocator.role("button", { name: "Clone 2 repositories" }))
          .toBeDisabled(false);
      }).pipe(Effect.provide(hostLayer(hub)));
    }),
  ),
);

test(
  "duplicate destinations block the clone and focus the invalid folder",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      return yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(GroupCloneDialog, propsFor(fleetOf(studio, mini)));

        yield* play.click(repositoryCheckbox("docs"));
        yield* play.click(changeFolder);
        yield* play.click(repositoryCheckbox("docs"));
        yield* play.type(destination(shop.key), "docs");

        const error = Locator.text("Another repository you chose uses this folder.");
        yield* play.expect(error).toExist();

        const invalid = play.root.get(destination(docs.key));
        const errorNode = play.root.get(Locator.attr("id", `destination-${docs.key}-error`));
        assert.equal(invalid.attrs?.["aria-invalid"], "true");
        assert.equal(invalid.attrs?.["aria-describedby"], errorNode.attrs?.id);

        yield* play.click(HtmlLocator.role("button", { name: "Clone 2 repositories" }));
        yield* play.expect(destination(docs.key)).toBeFocused();
        assert.equal(yield* Queue.size(requests), 0);
        assert.deepEqual(play.root.emitted, []);

        yield* play.type(destination(docs.key), "n");
        yield* play.expect(error).toBeAbsent();
        yield* play.expect(destination(docs.key)).toBeFocused();
        yield* play.type(destination(docs.key), "notes");
        assert.equal(HtmlLocator.value(play.root.get(destination(docs.key))), "notes");

        yield* play.click(HtmlLocator.role("button", { name: "Clone 2 repositories" }));

        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "StartBatch");
        assert.deepEqual(sent.payload, {
          request: {
            _tag: "CloneRepositories",
            groupName: "Tools",
            clones: [
              { repositoryKey: shop.key, machineId: mini.id, destination: "/work/docs" },
              { repositoryKey: docs.key, machineId: mini.id, destination: "/work/notes" },
            ],
          },
        });

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: sent.id,
          exit: Exit.succeed({ batchId }),
        });
        yield* TestHost.settle;
        assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
      }).pipe(Effect.provide(hostLayer(hub)));
    }),
  ),
);

test(
  "removing an edited repository folder blocks submit until the replacement is chosen",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const shallow: RepositoryMachine = {
        ...mini,
        discoveryRoots: [{ path: "/work/team", status: "Folder" }],
      };

      return yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(GroupCloneDialog, propsFor(fleetOf(studio, shallow)));

        yield* play.click(repositoryCheckbox("docs"));
        yield* play.click(changeFolder);
        yield* play.type(destination(shop.key), "copy");
        assert.equal(HtmlLocator.value(play.root.get(destination(shop.key))), "copy");

        play.root.setProps(
          propsFor(
            fleetOf(studio, {
              ...mini,
              discoveryRoots: [{ path: "/work", status: "Folder" }],
            }),
          ),
        );

        const error = Locator.text(
          "Choose a repository folder. The previous folder is no longer listed on this machine.",
        );

        yield* play.expect(error).toExist();
        assert.equal(HtmlLocator.value(play.root.get(destination(shop.key))), "copy");
        assert.equal(play.root.get(destination(shop.key)).attrs?.["aria-invalid"], "true");

        yield* play.click(HtmlLocator.role("button", { name: "Clone 1 repository" }));
        yield* play.expect(destination(shop.key)).toBeFocused();
        assert.equal(yield* Queue.size(requests), 0);
        assert.deepEqual(play.root.emitted, []);

        yield* play.click(HtmlLocator.role("button", { name: "Use /work" }));
        yield* play.expect(error).toBeAbsent();
        yield* play.expect(destination(shop.key)).toBeFocused();
        assert.equal(play.root.get(destination(shop.key)).attrs?.["aria-invalid"], undefined);
        assert.equal(HtmlLocator.value(play.root.get(destination(shop.key))), "copy");

        yield* play.click(HtmlLocator.role("button", { name: "Clone 1 repository" }));

        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "StartBatch");
        assert.deepEqual(sent.payload, {
          request: {
            _tag: "CloneRepositories",
            groupName: "Tools",
            clones: [{ repositoryKey: shop.key, machineId: mini.id, destination: "/work/copy" }],
          },
        });

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: sent.id,
          exit: Exit.succeed({ batchId }),
        });
        yield* TestHost.settle;
        assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
      }).pipe(Effect.provide(hostLayer(hub)));
    }),
  ),
);

test(
  "an explicit repository folder survives a root change while it stays configured",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      return yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(GroupCloneDialog, propsFor(fleetOf(studio, mini)));

        yield* play.click(repositoryCheckbox("docs"));
        yield* play.click(changeFolder);
        yield* play.change(HtmlLocator.role("combobox"), { value: "/src" });
        yield* play.type(destination(shop.key), "manual");

        play.root.setProps(
          propsFor(
            fleetOf(studio, {
              ...mini,
              discoveryRoots: [
                { path: "/other", status: "Folder" },
                { path: "/src", status: "Folder" },
              ],
            }),
          ),
        );

        assert.equal(HtmlLocator.value(play.root.get(destination(shop.key))), "manual");
        assert.equal(HtmlLocator.value(play.root.get(HtmlLocator.role("combobox"))), "/src");

        yield* play.click(HtmlLocator.role("button", { name: "Clone 1 repository" }));

        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "StartBatch");
        assert.deepEqual(sent.payload, {
          request: {
            _tag: "CloneRepositories",
            groupName: "Tools",
            clones: [{ repositoryKey: shop.key, machineId: mini.id, destination: "/src/manual" }],
          },
        });

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: sent.id,
          exit: Exit.succeed({ batchId }),
        });
        yield* TestHost.settle;
        assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
      }).pipe(Effect.provide(hostLayer(hub)));
    }),
  ),
);

test(
  "a failed clone keeps the draft for retry and reports the error before finishing",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      return yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(GroupCloneDialog, propsFor(fleetOf(studio, mini)));

        yield* play.click(repositoryCheckbox("docs"));
        yield* play.click(changeFolder);
        yield* play.type(destination(shop.key), "copy");
        yield* play.click(repositoryCheckbox("docs"));

        const submit = HtmlLocator.role("button", { name: "Clone 2 repositories" });

        const request = {
          request: {
            _tag: "CloneRepositories",
            groupName: "Tools",
            clones: [
              { repositoryKey: shop.key, machineId: mini.id, destination: "/work/copy" },
              { repositoryKey: docs.key, machineId: mini.id, destination: "/work/docs" },
            ],
          },
        } as const;

        for (const [failure, message] of [
          [
            new NoCloneSource({}),
            "No machine has an HTTPS or SSH origin for this repository, so there's nothing to clone from.",
          ],
          [new StorageUnavailable({}), new HubRequestUnconfirmed().message],
        ] as const) {
          yield* play.click(submit);
          yield* play.expect(HtmlLocator.role("button", { name: "Starting…" })).toBeDisabled();
          yield* play.expect(machineRadio(/mini/)).toBeDisabled();

          const sent = yield* Queue.take(requests);
          assert.equal(sent.tag, "StartBatch");
          assert.deepEqual(sent.payload, request);

          yield* write({ _tag: "Exit", clientId: 0, requestId: sent.id, exit: Exit.fail(failure) });
          yield* TestHost.settle;

          yield* play.expect(Locator.text(message)).toExist();
          yield* play.expect(submit).toBeDisabled(false);
          assert.equal(HtmlLocator.value(play.root.get(destination(shop.key))), "copy");
          assert.equal(HtmlLocator.checked(play.root.get(repositoryCheckbox("docs"))), true);
          assert.deepEqual(play.root.emitted, []);
        }

        yield* play.click(submit);
        assert.equal(Locator.textOf(play.root.get(HtmlLocator.role("status"))), "");
        const sent = yield* Queue.take(requests);
        assert.deepEqual(sent.payload, request);

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: sent.id,
          exit: Exit.succeed({ batchId }),
        });
        yield* TestHost.settle;

        assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
        yield* play.expect(submit).toBeDisabled(false);
      }).pipe(Effect.provide(hostLayer(hub)));
    }),
  ),
);

test(
  "a selected machine going offline blocks submission until it reconnects",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* testDashboard;
      const props = propsFor(fleetOf(studio, mini));

      const play = yield* HtmlPlay.make(GroupCloneDialog, props).pipe(
        Effect.provide(hostLayer(hub)),
      );

      const submit = HtmlLocator.role("button", { name: "Clone 2 repositories" });
      play.root.setProps(propsFor(fleetOf(studio, { ...mini, connection: offline.connection })));
      yield* play.expect(submit).toBeDisabled();
      play.root.setProps(props);
      yield* play.expect(submit).toBeDisabled(false);
      assert.equal(HtmlLocator.checked(play.root.get(machineRadio(/mini/))), true);
    }),
  ),
);

test("a repository with no remote is excluded and an empty choice cannot be submitted", () => {
  const local = {
    ...docs,
    checkouts: docs.checkouts.map(({ machineId, checkout }) => ({
      machineId,
      checkout: { ...checkout, originUrl: null },
    })),
  };

  const fleet = { ...fleetOf(studio, mini), repositories: [shop, local] };

  const scene = HtmlScene.start(MachineClones, {
    fleet,
    repositories: fleet.repositories,
    machine: mini,
    pending: false,
  });

  scene.expect(repositoryCheckbox("docs")).toBeDisabled();
  assert(scene.query(Locator.text("No remote to clone from")));
  scene.click(repositoryCheckbox("shop"));
  scene.expect(HtmlLocator.role("button", { name: "Clone" })).toBeDisabled();
  scene.submit(Locator.tag("form"));
  assert.equal(scene.pending.length, 0);
  scene.click(HtmlLocator.role("button", { name: "Cancel" })).emitted({ _tag: "Closed" });
});
