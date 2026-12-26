import { Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Plus } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { SortableRows } from "#/ui/SortableRows.ts";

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
    const several = groups.length > 1;

    return Dialog(h, {
      key: "manage",
      open: true,
      title: "Manage groups",
      onClose: Message.Closed(),
      content: [
        h.div.class("space-y-4 text-sm").children(
          groups.length === 0
            ? h.p.class("text-ink-muted").children(memberWords[kind].noGroups)
            : SortableRows(h, {
                className: "space-y-4",
                listClass: "rounded-xl border border-line p-1",
                rowClass: "min-h-13 gap-3 max-sm:gap-2 py-1.5 pe-2 max-xs:flex-wrap",
                heading: (moving) => [
                  several &&
                    h.p
                      .class("text-ink-muted")
                      .children(
                        moving === null
                          ? "Drag to reorder groups."
                          : `Select the handle where ${moving} should go, or use the arrow keys and Enter.`,
                      ),
                ],
                onOrder: (arranged) => Message.Arranged({ order: arranged }),
                rows: groups.map((group) => {
                  const count = members.filter(({ groupId }) => groupId === group.id).length;
                  const isBuiltIn = group.id === builtIn?.group.id;

                  return {
                    id: group.id,
                    name: group.name,
                    content: [
                      groupIcon(h, group, "size-4.5").attr("data-color", group.color ?? "none"),
                      h.span
                        .class(
                          "flex min-w-0 flex-1 items-baseline gap-x-2 max-sm:flex-col max-xs:basis-full max-xs:ps-2",
                        )
                        .children(
                          h.span.class("max-w-full truncate font-medium").children(group.name),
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
                        ? h.span.class("shrink-0 pe-1.5 text-ink-muted").children(builtIn.source)
                        : Button(h, {
                            size: "compact",
                            onPress: Message.OpenedEditor({ group }),
                          })
                            .attr("aria-label", `Edit ${group.name}`)
                            .children("Edit"),
                    ],
                  };
                }),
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
