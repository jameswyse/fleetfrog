import { Effect, Exit, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { groupedMachines, machineGroupCommands } from "../fleet/machineGroupCommands.ts";
import { cloud, controlledHub, fleet, homelab, machine } from "../fleet/testFleet.ts";
import { MachineOptions } from "./GroupOptions.ts";

import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

const button = (name: string) => HtmlLocator.role("button", { name });
const nameField = HtmlLocator.role("textbox", { name: "Name" });

const groups = [cloud, homelab];
const members = groupedMachines({ ...fleet, machines: [{ ...machine, groupId: homelab.id }] });

const openEditor = (group: MachineGroup | null) =>
  HtmlPlay.make(MachineOptions, {
    dialog: group === null ? { _tag: "Display" } : { _tag: "Edit", group },
    groups,
    members,
    view: defaultFleetView,
    columns: [],
  });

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
        yield* play.click(HtmlLocator.role("tab", { name: "Groups" }));
        yield* play.click(button("New group"));
        yield* play.click(button("Apply"));
        yield* play.expect(Locator.text("Enter a name for the group.")).toExist();
        yield* play.type(nameField, " homelab ");
        yield* play.click(button("Apply"));
        yield* play
          .expect(Locator.text("Another group has that name. Choose a different one."))
          .toExist();
        assert.equal(yield* Queue.size(sent), 0);

        yield* play.type(nameField, " Office ");
        yield* play.click(HtmlLocator.role("checkbox", { name: /studio/ }));
        yield* play.click(button("Apply"));

        const { payload } = yield* Queue.take(sent);
        assert(payload && "expected" in payload && "next" in payload);
        assert.deepEqual(payload.expected, { groups, members: { [machine.id]: homelab.id } });
        const added = payload.next.groups[2];
        assert(added);
        assert.equal(added.name, "Office");
        assert.deepEqual(payload.next.members, { [machine.id]: added.id });
      }),
    ),
  ),
);

test(
  "deletion can be undone and Cancel discards edits on both tabs",
  testEffect(() =>
    withEditor(homelab, ({ play, sent }) =>
      Effect.gen(function* () {
        yield* play.type(nameField, "Workshop");
        yield* play.click(button("Delete group"));
        assert.equal(play.root.all(button("Undo")).length, 1);
        yield* play.click(button("Undo"));
        yield* play.click(button("Edit Workshop"));
        yield* play.click(HtmlLocator.role("tab", { name: "Display" }));
        yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));
        yield* play.click(button("Preview"));
        assert.match(play.root.emitted[0], {
          _tag: "Previewed",
          preview: {
            view: { grouped: false },
            groups: { groups: [cloud, { ...homelab, name: "Workshop" }] },
          },
        });
        yield* play.click(button("Back to options"));
        yield* play.click(button("Cancel"));
        assert.equal(yield* Queue.size(sent), 0);
        assert.deepEqual(play.root.emitted.at(-1), { _tag: "Closed" });
      }),
    ),
  ),
);

test(
  "Apply sends deletions and edits together with the original groups and memberships",
  testEffect(() =>
    withEditor(cloud, ({ play, sent, write }) =>
      Effect.gen(function* () {
        yield* play.type(nameField, "Workshop");
        yield* play.click(button("Edit Homelab"));
        yield* play.click(button("Delete group"));
        play.root.setProps({
          dialog: { _tag: "Edit", group: cloud },
          groups: [{ ...cloud, color: null }, homelab],
          members: groupedMachines(fleet),
          view: defaultFleetView,
          columns: [],
        });
        yield* TestHost.settle;
        assert.equal(yield* Queue.size(sent), 0);
        yield* play.click(button("Apply"));
        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, {
          expected: { groups, members: { [machine.id]: homelab.id } },
          next: { groups: [{ ...cloud, name: "Workshop" }], members: {} },
        });
        yield* play.expect(button("Cancel")).toBeDisabled();
        play.root.setProps({
          dialog: { _tag: "Edit", group: cloud },
          groups,
          members,
          view: { ...defaultFleetView, compact: true },
          columns: [],
        });
        yield* TestHost.settle;
        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
      }),
    ),
  ),
);
