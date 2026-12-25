import { Effect, Equal, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { SortableList } from "effect/ui/kit";
import { GripVertical, Plus } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";

import { BuiltInGroup, withBuiltInGroup } from "./builtInGroup.ts";
import { ArrangeGroups, Group } from "./groupCommands.ts";
import { GroupEditor } from "./GroupEditor.ts";
import { groupIcon } from "./groupIcon.ts";
import { GroupMember, MemberKind, memberWords } from "./groupMembers.ts";

const Order = Schema.Array(Schema.String);

const Events = UiSchema.TaggedEnum({ Closed: {} });

const Message = UiSchema.TaggedEnum({
  Arranged: { order: Order },
  FinishedSave: { state: SaveState },
  ReceivedOrder: {},
  OpenedEditor: { group: Schema.NullOr(Group) },
  ClosedEditor: {},
  DeletedGroup: {},
  Closed: {},
});

const newGroupRef = Html.ref("New group", "button");

const listed = (props: {
  readonly groups: ReadonlyArray<Group>;
  readonly builtIn?: BuiltInGroup;
}) => (props.builtIn ? withBuiltInGroup(props.groups, props.builtIn) : props.groups);

const idsOf = (groups: ReadonlyArray<Group>) => groups.map(({ id }) => id);

function inOrder(groups: ReadonlyArray<Group>, order: typeof Order.Type | null) {
  if (order === null) {
    return groups;
  }

  const place = ({ id }: Group) => {
    const index = order.indexOf(id);

    return index === -1 ? order.length : index;
  };

  return groups.toSorted((left, right) => place(left) - place(right));
}

function moved(groups: ReadonlyArray<Group>, { from, to }: { from: number; to: number }) {
  const ids = idsOf(groups);

  return ids.toSpliced(from, 1).toSpliced(to, 0, ...ids.slice(from, from + 1));
}

function dragLayout({ from, to }: { from: number; to: number }, index: number) {
  const above = index < from;
  const displaced = above ? index >= to : index <= to;

  if (index === from) {
    return { row: "", content: "" };
  }

  return above
    ? {
        row: "translate-y-1/2",
        content: "[transform:translateY(-50%)] " + (displaced ? "translate-y-full" : ""),
      }
    : {
        row: "-translate-y-1/2",
        content: "[transform:translateY(50%)] " + (displaced ? "-translate-y-full" : ""),
      };
}

const limitDragToList = Mount.make(
  "LimitDragToList",
  { args: { above: Schema.Int, below: Schema.Int } },
  (row: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.runForEach(({ above, below }) =>
        Effect.sync(() => {
          row.style.setProperty("--rows-above", String(above));
          row.style.setProperty("--rows-below", String(below));
        }),
      ),
      Effect.as(Component.noop),
    ),
);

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
  props: Schema.Struct({
    kind: MemberKind,
    groups: Schema.Array(Group),
    members: Schema.Array(GroupMember),
    builtIn: Schema.optionalKey(BuiltInGroup),
  }),
  model: Schema.Struct({
    order: Schema.NullOr(Order),
    pending: Schema.Int,
    error: Schema.String,
    editor: Schema.NullOr(Schema.Struct({ group: Schema.NullOr(Group) })),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ order: null, pending: 0, error: "", editor: null }),
  onPropsChange: (props, previous) =>
    Equal.equals(idsOf(listed(props)), idsOf(listed(previous)))
      ? undefined
      : Message.ReceivedOrder(),
  update: {
    Arranged: ($, { order }) =>
      $.evolve({ order, pending: $.model.pending + 1, error: "" }).run(
        Command.map(ArrangeGroups.make({ groupIds: order }), (state) =>
          Message.FinishedSave({ state }),
        ),
      ),
    FinishedSave: ($, { state }) => {
      const pending = $.model.pending - 1;

      return pending === 0 && state._tag === "Failed"
        ? $.evolve({ pending, order: null, error: state.message })
        : $.evolve({ pending });
    },
    ReceivedOrder: ($) => ($.model.pending > 0 ? $.model : $.evolve({ order: null })),
    OpenedEditor: ($, { group }) => $.evolve({ editor: { group } }),
    ClosedEditor: ($) => $.evolve({ editor: null }),
    DeletedGroup: ($) =>
      $.evolve({ editor: null }).run(HtmlCommand.focus(newGroupRef, () => Component.noop)),
    Closed: ($) => $.emit(Events.Closed()),
  },
  view: (h, { order, error, editor }) => {
    const { kind, members, builtIn } = h.props;
    const groups = inOrder(listed(h.props), order);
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
            ? h.p.class("text-ink-muted").children(memberWords[kind].noGroups)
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
                            : "Drag to reorder groups.",
                        ),
                    sortable
                      .list(h.ul)
                      .class(
                        "rounded-xl border border-line p-1 " +
                          (dragging
                            ? "bg-fill before:fixed before:inset-0 before:z-20 before:cursor-grabbing"
                            : ""),
                      )
                      .children(
                        groups.map((group, index) => {
                          const layout =
                            moving !== undefined && dragging
                              ? dragLayout(moving, index)
                              : { row: "", content: "" };

                          const count = members.filter(
                            ({ groupId }) => groupId === group.id,
                          ).length;

                          const isBuiltIn = group.id === builtIn?.group.id;

                          return sortable
                            .item({ element: h.li, id: group.id })
                            .attr("data-color", group.color ?? "none")
                            .onMount(
                              limitDragToList({ above: index, below: groups.length - 1 - index }),
                            )
                            .class(
                              "group/row relative data-dragging:z-10 data-dragging:translate-y-[clamp(-100%*var(--rows-above),var(--sortable-drag-y),100%*var(--rows-below))] " +
                                (dragging
                                  ? layout.row
                                  : "data-drop-position:before:absolute data-drop-position:before:inset-x-0 data-drop-position:before:z-20 data-drop-position:before:h-0.5 data-drop-position:before:bg-accent data-[drop-position=after]:before:-bottom-px data-[drop-position=before]:before:-top-px"),
                            )
                            .children(
                              h.div
                                .class(
                                  "flex min-h-13 items-center gap-3 max-sm:gap-2 rounded-lg bg-surface py-1.5 pe-2 max-xs:flex-wrap group-data-moving/row:bg-accent-soft group-data-dragging/row:shadow-xl " +
                                    (several ? "cursor-grab ps-1 " : "ps-3 ") +
                                    (dragging
                                      ? "motion-safe:transition-[translate] motion-safe:duration-150 motion-safe:ease-out " +
                                        layout.content
                                      : ""),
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
                                      "flex min-w-0 flex-1 items-baseline gap-x-2 max-sm:flex-col max-xs:basis-full max-xs:ps-2",
                                    )
                                    .children(
                                      h.span
                                        .class("max-w-full font-medium wrap-anywhere")
                                        .children(group.name),
                                      h.span
                                        .class("shrink-0 text-ink-muted")
                                        .children(
                                          isBuiltIn
                                            ? builtIn.count
                                            : count === 0
                                              ? "Empty"
                                              : plural(count, kind),
                                        ),
                                    ),
                                  isBuiltIn
                                    ? h.span
                                        .class("shrink-0 pe-1.5 text-ink-muted")
                                        .children(builtIn.source)
                                    : Button(h, {
                                        size: "compact",
                                        onPress: Message.OpenedEditor({ group }),
                                      })
                                        .attr("aria-label", `Edit ${group.name}`)
                                        .children("Edit"),
                                ),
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
          h.p.attr("role", "status").class("text-danger empty:sr-only").children(error),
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
          GroupEditor(h, {
            key: editor.group?.id ?? "new",
            props: {
              kind,
              group: editor.group,
              groups: h.props.groups,
              members,
            },
            onEmit: {
              Closed: () => Message.ClosedEditor(),
              Deleted: () => Message.DeletedGroup(),
            },
          }),
      ],
    });
  },
});
