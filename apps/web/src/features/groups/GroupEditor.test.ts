import { Effect, Exit, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { groupedMachines, machineGroupCommands } from "../fleet/machineGroupCommands.ts";
import { cloud, controlledHub, fleet, homelab, machine } from "../fleet/testFleet.ts";
import { GroupEditor } from "./GroupEditor.ts";

import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

const button = (name: string) => HtmlLocator.role("button", { name });
const nameField = HtmlLocator.role("textbox", { name: "Name" });

const groups = [cloud, homelab];
const members = groupedMachines({ ...fleet, machines: [{ ...machine, groupId: homelab.id }] });

const openEditor = (group: MachineGroup | null) =>
  HtmlPlay.make(GroupEditor, { kind: "machine", group, groups, members });

const withEditor = <A, E, R>(
  group: MachineGroup | null,
  run: (
    editor: Omit<Effect.Success<typeof controlledHub>, "hub"> & {
      readonly play: Effect.Success<ReturnType<typeof openEditor>>;
    },
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { hub, ...dashboard } = yield* controlledHub;

    return yield* openEditor(group).pipe(
      Effect.flatMap((play) => run({ play, ...dashboard })),
      Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(hub))),
    );
  }).pipe(Effect.provide(TestHost.layer()));

test(
  "a new group needs a name no other group has, then saves with its machines",
  testEffect(() =>
    withEditor(null, ({ play, sent }) =>
      Effect.gen(function* () {
        yield* play.submit(Locator.tag("form"));
        yield* play.expect(Locator.text("Enter a name for the group.")).toExist();
        yield* play.type(nameField, " homelab ");
        yield* play.submit(Locator.tag("form"));
        yield* play
          .expect(Locator.text("Another group has that name. Choose a different one."))
          .toExist();
        assert.equal(yield* Queue.size(sent), 0);

        yield* play.type(nameField, " Office ");
        yield* play.click(HtmlLocator.role("checkbox", { name: /studio/ }));
        yield* play.submit(Locator.tag("form"));

        const { payload } = yield* Queue.take(sent);
        assert(payload && "group" in payload && "machines" in payload);
        assert.equal(payload.group.name, "Office");
        assert.deepEqual(payload.machines, [machine.id]);
        assert.match(payload, {
          membershipChanges: [{ machineId: machine.id, groupId: homelab.id }],
        });
      }),
    ),
  ),
);

test(
  "deleting a group says what happens to its machines and waits for confirmation",
  testEffect(() =>
    withEditor(homelab, ({ play, sent, write }) =>
      Effect.gen(function* () {
        yield* play.click(button("Delete group"));
        yield* play
          .expect(Locator.text("Its 1 machine will stay in your fleet without a group."))
          .toExist();
        assert.equal(yield* Queue.size(sent), 0);

        yield* play.click(button("Delete group"));
        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, { groupId: homelab.id });
        yield* play.expect(button("Cancel")).toBeDisabled();
        yield* play.expect(button("Close")).toBeAbsent();

        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.deepEqual(play.root.emitted, [{ _tag: "Deleted" }]);
      }),
    ),
  ),
);

test(
  "a machine group edit sends the values the person started with",
  testEffect(() =>
    withEditor(homelab, ({ play, sent }) =>
      Effect.gen(function* () {
        play.root.setProps({
          kind: "machine",
          group: homelab,
          groups: [cloud, { ...homelab, color: null }],
          members,
        });
        yield* play.type(nameField, "Workshop");
        yield* play.submit(Locator.tag("form"));
        const { payload } = yield* Queue.take(sent);
        assert.match(payload, {
          expected: homelab,
          membershipChanges: [],
          group: { name: "Workshop" },
        });
      }),
    ),
  ),
);

test(
  "a live update between selection and save keeps the machine's original group as the expected value",
  testEffect(() =>
    withEditor(cloud, ({ play, sent }) =>
      Effect.gen(function* () {
        yield* play.click(HtmlLocator.role("checkbox", { name: /studio/ }));
        play.root.setProps({
          kind: "machine",
          group: cloud,
          groups,
          members: groupedMachines({ ...fleet, machines: [{ ...machine, groupId: null }] }),
        });
        yield* TestHost.settle;
        yield* play.submit(Locator.tag("form"));
        const { payload } = yield* Queue.take(sent);
        assert.match(payload, {
          membershipChanges: [{ machineId: machine.id, groupId: homelab.id }],
        });
      }),
    ),
  ),
);

test(
  "undoing a checkbox change leaves newer assignments alone",
  testEffect(() =>
    withEditor(cloud, ({ play, sent }) =>
      Effect.gen(function* () {
        const checkbox = HtmlLocator.role("checkbox", { name: /studio/ });
        yield* play.click(checkbox);
        yield* play.click(checkbox);
        play.root.setProps({
          kind: "machine",
          group: cloud,
          groups,
          members: groupedMachines({ ...fleet, machines: [{ ...machine, groupId: cloud.id }] }),
        });
        yield* TestHost.settle;
        yield* play.type(nameField, "Hosted");
        yield* play.submit(Locator.tag("form"));
        const { payload } = yield* Queue.take(sent);
        assert.match(payload, { membershipChanges: [], machines: [machine.id] });
      }),
    ),
  ),
);
