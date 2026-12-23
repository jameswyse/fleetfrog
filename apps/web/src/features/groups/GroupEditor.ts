import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Search } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { GroupColorPicker } from "#/ui/GroupColorPicker.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { TextField } from "#/ui/TextField.ts";
import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { GroupColor, maximumGroupNameLength } from "@fleetfrog/protocol/domain/group";

import { SaveState } from "../settings/SaveState.ts";
import { DeleteGroup, Group, SaveGroup } from "./groupCommands.ts";
import { GroupMember, memberArt, MemberKind, memberWords } from "./groupMembers.ts";

const Events = UiSchema.TaggedEnum({ Closed: {}, Deleted: {} });

const Message = UiSchema.TaggedEnum({
  Named: { name: Schema.String },
  ChoseColor: { color: Schema.NullOr(GroupColor) },
  ChangedIcon: { icon: DirectoryIcon },
  StartedReading: {},
  RefusedImage: { message: Schema.String },
  Searched: { search: Schema.String },
  ConfirmedSearch: {},
  CheckedMember: { id: Schema.String, checked: Schema.Boolean },
  Submitted: {},
  AskedToDelete: {},
  KeptGroup: {},
  ConfirmedDelete: {},
  Finished: { state: SaveState },
  Closed: {},
});

const nameRef = Html.ref("Group name", "input");

const LazyIconPicker = Component.lazy("IconPicker", () =>
  import("#/ui/IconPicker.ts").then((module) => module.IconPicker),
);

const finished = (state: SaveState) => Message.Finished({ state });

const manyMembers = 8;

const Choices = Schema.Record(Schema.String, Schema.Boolean);

const belongsTo = (group: Group | null) => (member: GroupMember) =>
  group !== null && member.groupId === group.id;

function chosenMembers(
  { group, members }: { group: Group | null; members: ReadonlyArray<GroupMember> },
  choices: typeof Choices.Type,
) {
  return members
    .filter((member) => choices[member.id] ?? belongsTo(group)(member))
    .map(({ id }) => id);
}

export const GroupEditor = Html.component({
  name: "GroupEditor",
  props: Schema.Struct({
    kind: MemberKind,
    group: Schema.NullOr(Group),
    groups: Schema.Array(Group),
    members: Schema.Array(GroupMember),
  }),
  model: Schema.Struct({
    name: Schema.String,
    color: Schema.NullOr(GroupColor),
    icon: DirectoryIcon,
    choices: Choices,
    search: Schema.String,
    reading: Schema.Boolean,
    deleting: Schema.Boolean,
    pending: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    error: Schema.String,
  }),
  message: Message,
  events: Events,
}).make({
  init: ({ props: { group } }) => ({
    name: group?.name ?? "",
    color: group?.color ?? null,
    icon: group?.icon ?? null,
    choices: {},
    search: "",
    reading: false,
    deleting: false,
    pending: false,
    problem: null,
    error: "",
  }),
  update: {
    Named: ($, { name }) => $.evolve({ name, problem: null }),
    ChoseColor: ($, { color }) => $.evolve({ color }),
    ChangedIcon: ($, { icon }) => $.evolve({ icon, reading: false, error: "" }),
    StartedReading: ($) => $.evolve({ reading: true, error: "" }),
    RefusedImage: ($, { message }) => $.evolve({ reading: false, error: message }),
    Searched: ($, { search }) => $.evolve({ search }),
    ConfirmedSearch: ($) => $.model,
    CheckedMember: ($, { id, checked }) =>
      $.evolve({ choices: (choices) => ({ ...choices, [id]: checked }) }),
    Submitted: ($) => {
      const { group, groups } = $.props;
      const { color, icon, choices, pending, reading } = $.model;
      const name = $.model.name.trim();
      const id = group?.id ?? SecureRandom.uuidV4Unsafe();

      if (pending || reading) {
        return $.model;
      }

      const taken = groups.some(
        (other) => other.id !== id && other.name.toLowerCase() === name.toLowerCase(),
      );

      if (name === "" || taken) {
        return $.evolve({
          problem: taken
            ? "Another group has that name. Choose a different one."
            : "Enter a name for the group.",
        }).run(HtmlCommand.focus(nameRef, () => Component.noop));
      }

      return $.evolve({ pending: true, problem: null, error: "" }).run(
        Command.map(
          SaveGroup.make({
            group: { id, name, color, icon },
            members: chosenMembers($.props, choices),
          }),
          finished,
        ),
      );
    },
    AskedToDelete: ($) => $.evolve({ deleting: true, error: "" }),
    KeptGroup: ($) => $.evolve({ deleting: false, error: "" }),
    ConfirmedDelete: ($) =>
      $.props.group === null || $.model.pending
        ? $.model
        : $.evolve({ pending: true, error: "" }).run(
            Command.map(DeleteGroup.make({ groupId: $.props.group.id }), finished),
          ),
    Finished: ($, { state }) =>
      state._tag === "Failed"
        ? $.evolve({ pending: false, error: state.message })
        : $.emit($.model.deleting ? Events.Deleted() : Events.Closed()),
    Closed: ($) => $.emit(Events.Closed()),
  },
  view: (h, model) => {
    const { kind, group, groups, members } = h.props;

    const { name, color, icon, choices, search, reading, deleting, pending, problem, error } =
      model;

    const chosen = chosenMembers(h.props, choices);
    const words = memberWords[kind];
    const status = h.p.attr("role", "status").class("text-danger").children(error);

    if (deleting && group !== null) {
      const count = members.filter(belongsTo(group)).length;

      return Dialog(h, {
        key: "delete",
        open: true,
        title: `Delete ${group.name}?`,
        onClose: Message.KeptGroup(),
        dismissible: !pending,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p(count === 0 ? "The group is empty." : `Its ${plural(count, kind)} ${words.kept}`),
            status,
            h.div.class("flex justify-end gap-3").children(
              Button(h, { onPress: Message.KeptGroup(), disabled: pending }).children("Cancel"),
              Button(h, {
                tone: "danger",
                disabled: pending,
                onPress: Message.ConfirmedDelete(),
              }).children(pending ? "Deleting…" : "Delete group"),
            ),
          ),
        ],
      });
    }

    const query = search.trim().toLowerCase();

    const found = members
      .filter((member) => member.name.toLowerCase().includes(query))
      .toSorted((left, right) => Number(belongsTo(group)(right)) - Number(belongsTo(group)(left)));

    return Dialog(h, {
      key: "edit",
      open: true,
      title: group === null ? "New group" : `Edit ${group.name}`,
      onClose: Message.Closed(),
      dismissible: !pending,
      content: [
        h.form
          .attr("novalidate", "")
          .on("submit", Message.Submitted())
          .class("space-y-5 text-sm")
          .children(
            TextField(h, {
              label: "Name",
              name: "name",
              value: name,
              disabled: pending,
              element: h.input.ref(nameRef).attrs({
                autocomplete: "off",
                autofocus: "",
                placeholder: words.exampleGroup,
                maxlength: String(maximumGroupNameLength),
              }),
              ...(problem !== null && { error: problem }),
              onUpdate: (value) => Message.Named({ name: value }),
            }),
            h.fieldset.class("min-w-0").children(
              h.legend
                .class("mb-2 font-medium")
                .children(
                  words.title,
                  chosen.length > 0 &&
                    h.span
                      .class("ms-2 font-normal text-ink-muted tabular-nums")
                      .children(`${chosen.length} chosen`),
                ),
              members.length === 0
                ? h.p.class("text-ink-muted").children(words.empty)
                : h.div.class("overflow-hidden rounded-md border border-line").children(
                    members.length > manyMembers &&
                      h.div.class("relative border-b border-line").children(
                        Icon(
                          h,
                          Search,
                          "pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-muted",
                        ),
                        h.input
                          .attrs({
                            type: "search",
                            "aria-label": `Search ${words.title.toLowerCase()}`,
                            placeholder: `Search ${words.title.toLowerCase()}`,
                          })
                          .value(search)
                          .on("input", ({ value }) => Message.Searched({ search: value }))
                          .on(
                            "keydown",
                            ({ key, composing }) =>
                              key === "Enter" && !composing ? Message.ConfirmedSearch() : undefined,
                            { preventDefault: true },
                          )
                          .class(
                            "min-h-10 w-full bg-canvas ps-9 pe-3 text-base focus-visible:-outline-offset-2 sm:text-sm",
                          ),
                      ),
                    h.ul.class("max-h-60 overflow-auto overscroll-contain").children(
                      found.map((member) => {
                        const { id } = member;
                        const current = groups.find((other) => other.id === member.groupId);

                        return h.li.key(id).children(
                          h.label
                            .class(
                              "flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-surface-raised",
                            )
                            .children(
                              h.input
                                .attr("type", "checkbox")
                                .disabled(pending)
                                .checked(chosen.includes(id))
                                .on("change", ({ checked }) =>
                                  Message.CheckedMember({ id, checked }),
                                )
                                .class("size-4 shrink-0 accent-accent"),
                              memberArt(h, member),
                              h.span
                                .class("min-w-0 flex-1 font-medium wrap-anywhere")
                                .children(member.name),
                              current !== undefined &&
                                current.id !== group?.id &&
                                h.span
                                  .class("max-w-[40%] shrink-0 truncate text-xs text-ink-muted")
                                  .children(`In ${current.name}`),
                            ),
                        );
                      }),
                    ),
                    h.p
                      .attr("role", "status")
                      .class("p-3 text-ink-muted empty:sr-only empty:p-0")
                      .children(found.length === 0 && `No ${words.title.toLowerCase()} match.`),
                  ),
              h.p.class("mt-2 text-ink-muted").children(words.oneGroup),
            ),
            GroupColorPicker(h, {
              legend: "Colour",
              value: color,
              disabled: pending,
              onChoose: (value) => Message.ChoseColor({ color: value }),
            }),
            LazyIconPicker(h, {
              props: {
                icon,
                fallback: "group",
                uploads: kind === "project",
                disabled: pending || reading,
              },
              onEmit: (event) => event,
              fallback: ({ _tag }) =>
                _tag === "Failure"
                  ? h.p
                      .attr("role", "alert")
                      .class("py-6 text-center text-ink-muted")
                      .children("Unable to load the icons. Close this and try again.")
                  : PanelLoading(h, "Loading icons…", "py-6"),
            }),
            status,
            h.div.class("flex flex-wrap items-center justify-end gap-3").children(
              group !== null &&
                Button(h, {
                  tone: "danger",
                  className: "me-auto",
                  disabled: pending || reading,
                  onPress: Message.AskedToDelete(),
                }).children("Delete group"),
              Button(h, { onPress: Message.Closed(), disabled: pending }).children("Cancel"),
              Button(h, { tone: "primary", type: "submit", disabled: pending || reading }).children(
                pending ? "Saving…" : group === null ? "Create group" : "Save",
              ),
            ),
          ),
      ],
    });
  },
});
