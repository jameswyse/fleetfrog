import { Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { focusTrigger, focusBack } from "#/ui/LazyIconPicker.ts";
import { SaveState } from "#/ui/SaveState.ts";
import {
  FleetView,
  ProjectsView,
  FleetColumn,
  projectColumns,
  defaultFleetView,
  defaultProjectsView,
} from "@fleetfrog/protocol/domain/preferences";

import { overviewOptions } from "../overview/overviewMenus.ts";
import { appliedView, editView, viewDraft } from "../overview/ViewDialog.ts";
import { BuiltInGroup, withBuiltInGroup } from "./builtInGroup.ts";
import { GroupSet, SaveGroups } from "./groupCommands.ts";
import {
  addGroup,
  GroupDialog,
  GroupDraft,
  GroupSource,
  pendingGroups,
  startGroups,
} from "./groupDraft.ts";
import { GroupPanel, groupName, groupRow, newGroup } from "./GroupPanel.ts";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

import type { MemberKind } from "./groupMembers.ts";

export const groupPreview = <S extends Schema.Top>(view: S) =>
  Schema.NullOr(
    Schema.Struct({ view, groups: GroupSet, details: Schema.optionalKey(Schema.Boolean) }),
  );

const Tab = Schema.Literals(["display", "groups"]);
const focusName = HtmlCommand.focus(groupName, () => Component.noop);

function makeGroupOptions<C extends string, I, V extends OverviewView<C>>(
  kind: Exclude<MemberKind, "repository">,
  View: Schema.Codec<V, I>,
  defaultView: V,
  column: Schema.Codec<C, string>,
) {
  const Preview = groupPreview(View);
  const Draft = viewDraft(View);

  const Events = UiSchema.TaggedEnum({
    Previewed: { preview: Preview },
    Applied: { view: View, details: Schema.optionalKey(Schema.Boolean) },
    Closed: {},
  });

  const applied = (
    view: typeof View.Type,
    saved: typeof View.Type,
    draft: typeof Draft.Type,
    current: boolean | undefined,
  ) => {
    const details = draft?.details ?? current;

    return Equal.equals(view, saved) && details === current
      ? Events.Closed()
      : Events.Applied({ view, ...(details !== undefined && { details }) });
  };

  const Message = UiSchema.TaggedEnum({
    Display: { draft: Draft },
    GroupEdit: { groups: GroupDraft },
    ReceivedBuiltIn: { builtIn: BuiltInGroup },
    Add: {},
    Select: { id: Schema.String },
    Back: {},
    ToggleIcons: {},
    Tab: { tab: Tab },
    StartedReading: {},
    FailedImage: { error: Schema.String },
    Apply: { view: View },
    Saved: { state: SaveState },
  });

  return Html.component({
    name: kind === "machine" ? "MachineOptions" : "ProjectOptions",
    props: Schema.Struct({
      ...GroupSource.fields,
      dialog: GroupDialog,
      phoneDetails: Schema.optionalKey(Schema.Boolean),
      view: View,
      columns: Schema.Array(Schema.Struct({ column, label: Schema.String })),
      offered: Schema.optionalKey(Schema.Array(column)),
    }),
    slots: ["actions"],
    model: Schema.Struct({
      draft: Draft,
      groups: GroupDraft,
      tab: Tab,
      pending: Schema.Boolean,
      reading: Schema.Boolean,
      picking: Schema.Boolean,
      error: Schema.String,
    }),
    message: Message,
    events: Events,
  }).make({
    init: ({ props }) => ({
      draft: editView(null, props.view),
      groups: startGroups(props, props.dialog),
      tab: props.dialog._tag === "Display" ? "display" : "groups",
      pending: false,
      reading: false,
      picking: false,
      error: "",
    }),
    onPropsChange: ({ builtIn }, previous) =>
      builtIn && !previous.builtIn ? Message.ReceivedBuiltIn({ builtIn }) : undefined,
    update: {
      ReceivedBuiltIn: ($, { builtIn }) => {
        const draft = $.model.groups;

        return draft.builtIn
          ? $.model
          : $.evolve({
              groups: {
                ...draft,
                builtIn,
                expected: { ...draft.expected, sandboxesBefore: builtIn.before },
                groups: withBuiltInGroup(draft.groups, builtIn),
              },
            });
      },
      Tab: ($, { tab }) =>
        $.model.reading || $.model.pending ? $.model : $.evolve({ tab, picking: false }),
      GroupEdit: ($, { groups }) => {
        const next = $.evolve({ groups, reading: false, error: "" });

        return groups.selected === null && $.model.groups.selected !== null
          ? next.run(HtmlCommand.focus(newGroup, () => Component.noop))
          : next;
      },
      ToggleIcons: ($) =>
        $.evolve({ picking: !$.model.picking }).run($.model.picking ? focusTrigger : focusBack),
      Add: ($) =>
        $.evolve({ picking: false, groups: addGroup($.model.groups), error: "" }).run(focusName),
      Select: ($, { id }) =>
        $.evolve({
          picking: false,
          groups: { ...$.model.groups, selected: id, editing: true, search: "" },
          error: "",
        }).run(focusName),
      Back: ($) => {
        const { selected } = $.model.groups;

        return $.evolve({ groups: { ...$.model.groups, editing: false } }).run(
          HtmlCommand.focus(selected ? groupRow.at(selected) : newGroup, () => Component.noop),
        );
      },
      StartedReading: ($) => $.evolve({ reading: true, error: "" }),
      FailedImage: ($, { error }) => $.evolve({ reading: false, error }),
      Display: ($, { draft }) => {
        if (!draft) {
          return $.emit(Events.Closed());
        }

        if (!draft.preview) {
          const next = $.evolve({ draft });

          return $.model.draft?.preview ? next.emit(Events.Previewed({ preview: null })) : next;
        }

        const groups = $.model.groups;
        const result = pendingGroups(groups);

        if (!result.next) {
          return $.evolve({
            tab: "groups",
            picking: false,
            groups: { ...groups, selected: result.id, editing: true },
            error: result.error,
          }).run(focusName);
        }

        return $.evolve({ draft }).emit(
          Events.Previewed({
            preview: {
              view: draft.view,
              groups: result.next,
              ...(draft.details !== undefined && { details: draft.details }),
            },
          }),
        );
      },
      Apply: ($, { view }) => {
        const groups = $.model.groups;
        const result = pendingGroups(groups);

        if (!result.next) {
          return $.evolve({
            tab: "groups",
            picking: false,
            groups: { ...groups, selected: result.id, editing: true },
            error: result.error,
          }).run(focusName);
        }

        if (Equal.equals(groups.expected, result.next)) {
          return $.emit(applied(view, $.props.view, $.model.draft, $.props.phoneDetails));
        }

        return $.evolve({ pending: true, error: "" }).run(
          Command.map(
            SaveGroups.make({
              expected: groups.expected,
              next: result.next,
              revision: groups.revision,
            }),
            (state) => Message.Saved({ state }),
          ),
        );
      },
      Saved: ($, { state }) => {
        if (state._tag === "Failed") {
          return $.evolve({ pending: false, error: state.message });
        }

        const view = appliedView($.props.view, $.model.draft);

        return $.emit(applied(view, $.props.view, $.model.draft, $.props.phoneDetails));
      },
    },
    view: (h, { groups, tab, draft, pending, reading, picking, error }) => {
      const busy = pending || reading;

      return overviewOptions(h, {
        ...(kind === "project" && { actions: h.slots.actions }),
        view: h.props.view,
        ...(h.props.phoneDetails !== undefined && { phoneDetails: h.props.phoneDetails }),
        defaultView,
        draft,
        columns: h.props.columns,
        offers: (name) => h.props.offered?.includes(name) ?? true,
        hasGroups: groups.groups.some(
          (g) => g.id !== groups.builtIn?.group.id && !groups.deleted.includes(g.id),
        ),
        onDraft: (next) => Message.Display({ draft: next }),
        onApply: (view) => Message.Apply({ view }),
        groups: {
          current: tab,
          onChoose: (value) => Message.Tab({ tab: value }),
          busy,
          error,
          content: [
            GroupPanel(h, {
              picking,
              onToggleIcons: Message.ToggleIcons(),
              draft: groups,
              kind,
              members: h.props.members,
              busy,
              onChange: (next) => Message.GroupEdit({ groups: next }),
              onAdd: Message.Add(),
              onBack: Message.Back(),
              onSelect: (id) => Message.Select({ id }),
              onRead: Message.StartedReading(),
              onError: (message) => Message.FailedImage({ error: message }),
            }),
          ],
        },
      });
    },
  });
}

export const MachineOptions = makeGroupOptions("machine", FleetView, defaultFleetView, FleetColumn);

export const ProjectOptions = makeGroupOptions(
  "project",
  ProjectsView,
  defaultProjectsView,
  Schema.Literals(projectColumns),
);
