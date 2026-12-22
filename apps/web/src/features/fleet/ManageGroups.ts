import { Effect, Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { SortableList } from "effect/ui/kit";
import { GripVertical, Plus } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";
import { MachineGroup, MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { save, SaveState } from "../settings/SaveState.ts";
import { groupIcon } from "./groupIcon.ts";
import { MachineGroupEditor } from "./MachineGroupEditor.ts";

const Order = Schema.Array(MachineGroupId);

const Events = UiSchema.TaggedEnum({ Closed: {} });

const Message = UiSchema.TaggedEnum({
  Arranged: { order: Order },
  FinishedSave: { order: Order, state: SaveState },
  ReceivedOrder: {},
  OpenedEditor: { group: Schema.NullOr(MachineGroup) },
  ClosedEditor: {},
  DeletedGroup: {},
  Closed: {},
});

const newGroupRef = Html.ref("New group", "button");

class ArrangeMachineGroups extends Command.Service<ArrangeMachineGroups>()(
  "web/ArrangeMachineGroups",
  { args: { groupIds: Order }, success: SaveState },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (arranged) => save(hub.write((client) => client.ArrangeMachineGroups(arranged))),
    ),
  );
}

const saveOrder = (order: typeof Order.Type) =>
  Command.map(ArrangeMachineGroups.make({ groupIds: order }), (state) =>
    Message.FinishedSave({ order, state }),
  );

const idsOf = (groups: ReadonlyArray<MachineGroup>) => groups.map(({ id }) => id);

function inOrder(groups: ReadonlyArray<MachineGroup>, order: typeof Order.Type | null) {
  if (order === null) {
    return groups;
  }

  const place = ({ id }: MachineGroup) => {
    const index = order.indexOf(id);

    return index === -1 ? order.length : index;
  };

  return groups.toSorted((left, right) => place(left) - place(right));
}

function moved(groups: ReadonlyArray<MachineGroup>, { from, to }: { from: number; to: number }) {
  const ids = idsOf(groups);

  return ids.toSpliced(from, 1).toSpliced(to, 0, ...ids.slice(from, from + 1));
}

const moves = {
  PickedUp: ({ name, place }: { name: string; place: string }) =>
    `${name} picked up, ${place}. Use the arrow keys to move it, Enter to drop it or Escape to cancel.`,
  Moved: ({ name, place }: { name: string; place: string }) => `${name}, ${place}.`,
  Dropped: ({ name, place }: { name: string; place: string }) => `${name} dropped, ${place}.`,
  Cancelled: ({ name, place }: { name: string; place: string }) =>
    `Move cancelled. ${name}, ${place}.`,
};

export const ManageGroups = Html.component({
  name: "ManageGroups",
  props: Schema.Struct({ fleet: Fleet }),
  model: Schema.Struct({
    order: Schema.NullOr(Order),
    saving: Schema.Boolean,
    error: Schema.String,
    editor: Schema.NullOr(Schema.Struct({ group: Schema.NullOr(MachineGroup) })),
  }),
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: () => ({ order: null, saving: false, error: "", editor: null }),
    onPropsChange: ({ fleet }, previous) =>
      Equal.equals(idsOf(fleet.groups), idsOf(previous.fleet.groups))
        ? undefined
        : Message.ReceivedOrder(),
    update: {
      Arranged: ($, { order }) => {
        const next = $.evolve({ order, saving: true, error: "" });

        return $.model.saving ? next : next.run(saveOrder(order));
      },
      FinishedSave: ($, { order, state }) => {
        if (state._tag === "Failed") {
          return $.evolve({ order: null, saving: false, error: state.message });
        }

        const latest = $.model.order;

        return latest === null || Equal.equals(latest, order)
          ? $.evolve({ saving: false })
          : $.run(saveOrder(latest));
      },
      ReceivedOrder: ($) => ($.model.saving ? $.model : $.evolve({ order: null })),
      OpenedEditor: ($, { group }) => $.evolve({ editor: { group } }),
      ClosedEditor: ($) => $.evolve({ editor: null }),
      DeletedGroup: ($) =>
        $.evolve({ editor: null }).run(HtmlCommand.focus(newGroupRef, () => Component.noop)),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { order, error, editor }) => {
      const { fleet } = h.props;
      const groups = inOrder(fleet.groups, order);
      const nameOf = (id: string) => groups.find((group) => group.id === id)?.name ?? "";
      const several = groups.length > 1;

      const handle = h.button.forward((node) => node.attr("style", undefined));

      return Dialog(h, {
        key: "manage",
        open: true,
        title: "Manage groups",
        onClose: Message.Closed(),
        content: [
          h.div.class("space-y-4 text-sm").children(
            groups.length === 0
              ? h.p
                  .class("text-ink-muted")
                  .children("No groups yet. Groups sort your machines into sections.")
              : SortableList(h, {
                  props: { items: idsOf(groups), disabled: !several },
                  onEmit: (move) => Message.Arranged({ order: moved(groups, move) }),
                  view: (sortable) => {
                    const { moving, dragging, announcement } = sortable;

                    return h.div.class("space-y-4").children(
                      several &&
                        h.p
                          .class("text-ink-muted")
                          .children(
                            moving !== undefined && !dragging
                              ? `Select the handle where ${nameOf(moving.id)} should go, or use the arrow keys and Enter.`
                              : "Drag groups into the order you want to see them in.",
                          ),
                      sortable
                        .list(h.ul)
                        .class("divide-y divide-line rounded-xl border border-line")
                        .children(
                          groups.map((group) => {
                            const members = fleet.machines.filter(
                              ({ groupId }) => groupId === group.id,
                            ).length;

                            return sortable
                              .item({ element: h.li, id: group.id })
                              .attr("data-color", group.color ?? "none")
                              .class(
                                "relative flex min-h-13 items-center gap-3 bg-surface py-1.5 ps-2 pe-3 first:rounded-t-xl last:rounded-b-xl data-moving:bg-accent-soft data-dragging:z-10 data-dragging:translate-y-(--sortable-drag-y) data-dragging:rounded-xl data-dragging:shadow-xl data-drop-position:before:absolute data-drop-position:before:inset-x-0 data-drop-position:before:z-20 data-drop-position:before:h-0.5 data-drop-position:before:bg-accent data-[drop-position=after]:before:-bottom-px data-[drop-position=before]:before:-top-px" +
                                  (several ? " cursor-grab" : " ps-4"),
                              )
                              .children(
                                several &&
                                  sortable
                                    .handle({ element: handle, id: group.id })
                                    .attr("aria-label", `Move ${group.name}`)
                                    .class(
                                      "grid size-9 shrink-0 cursor-grab touch-none place-items-center rounded-md text-ink-muted select-none hover:bg-surface-raised hover:text-ink",
                                    )
                                    .children(Icon(h, GripVertical)),
                                groupIcon(h, group, "size-4.5"),
                                h.span
                                  .class(
                                    "flex min-w-0 flex-1 items-baseline gap-x-2 max-sm:flex-col",
                                  )
                                  .children(
                                    h.span
                                      .class("max-w-full truncate font-medium")
                                      .children(group.name),
                                    h.span
                                      .class("shrink-0 text-ink-muted")
                                      .children(
                                        members === 0 ? "Empty" : plural(members, "machine"),
                                      ),
                                  ),
                                Button(h, {
                                  size: "compact",
                                  onPress: Message.OpenedEditor({ group }),
                                })
                                  .attr("aria-label", `Edit ${group.name}`)
                                  .children("Edit"),
                              );
                          }),
                        ),
                      sortable.status(h.p.class("sr-only")).children(
                        announcement === undefined
                          ? ""
                          : moves[announcement._tag]({
                              name: nameOf(announcement.id),
                              place: `position ${announcement.position} of ${announcement.count}`,
                            }),
                      ),
                    );
                  },
                }),
            h.p.attr("role", "status").class("text-danger empty:hidden").children(error),
            h.button
              .ref(newGroupRef)
              .attr("type", "button")
              .on("click", Message.OpenedEditor({ group: null }))
              .class(
                "inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-surface px-3 font-medium hover:bg-surface-raised",
              )
              .children(Icon(h, Plus), "New group"),
          ),
          editor !== null &&
            MachineGroupEditor(h, {
              key: editor.group?.id ?? "new",
              props: { group: editor.group, fleet },
              onEmit: {
                Closed: () => Message.ClosedEditor(),
                Deleted: () => Message.DeletedGroup(),
              },
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(ArrangeMachineGroups.layer));
