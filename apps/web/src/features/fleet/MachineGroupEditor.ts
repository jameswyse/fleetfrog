import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { GroupColorPicker } from "#/ui/GroupColorPicker.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";
import { TextField } from "#/ui/TextField.ts";
import { Fleet, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { GroupColor } from "@fleetfrog/protocol/domain/groupColor";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  MachineGroup,
  MachineGroupId,
  maximumMachineGroupNameLength,
} from "@fleetfrog/protocol/domain/machineGroup";

import { save, SaveState } from "../settings/SaveState.ts";

const Events = UiSchema.TaggedEnum({ Closed: {}, Deleted: {} });

const Change = Schema.TaggedUnion({
  Save: { group: MachineGroup, machines: Schema.Array(MachineId) },
  Delete: { groupId: MachineGroupId },
});

const Message = UiSchema.TaggedEnum({
  Named: { name: Schema.String },
  ChoseColor: { color: Schema.NullOr(GroupColor) },
  ChoseIcon: { icon: Schema.String },
  CheckedMachine: { machineId: MachineId, checked: Schema.Boolean },
  Submitted: {},
  AskedToDelete: {},
  KeptGroup: {},
  ConfirmedDelete: {},
  Finished: { state: SaveState },
  Closed: {},
});

const nameRef = Html.ref("Group name", "input");

const defaultIcon = "folder";

const suggestedIcons = [
  defaultIcon,
  "monitor",
  "laptop",
  "server",
  "cloud",
  "house",
  "building",
  "briefcase",
  "network",
  "database",
  "hard-drive",
  "cpu",
  "code",
  "flask-conical",
  "container",
  "gamepad-2",
  "tv",
];

const LazySymbolGrid = Component.lazy("SymbolGrid", () =>
  import("#/ui/SymbolGrid.ts").then((module) => module.SymbolGrid),
);

class ChangeMachineGroup extends Command.Service<ChangeMachineGroup>()("web/ChangeMachineGroup", {
  args: { change: Change },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ change }) =>
          save(
            hub.write((client) =>
              change._tag === "Save"
                ? client.SaveMachineGroup({ group: change.group, machines: change.machines })
                : client.DeleteMachineGroup({ groupId: change.groupId }),
            ),
          ),
    ),
  );
}

const change = (value: typeof Change.Type) =>
  Command.map(ChangeMachineGroup.make({ change: value }), (state) => Message.Finished({ state }));

export const MachineGroupEditor = Html.component({
  name: "MachineGroupEditor",
  props: Schema.Struct({ group: Schema.NullOr(MachineGroup), fleet: Fleet }),
  model: Schema.Struct({
    name: Schema.String,
    color: Schema.NullOr(GroupColor),
    icon: Schema.NullOr(Schema.String),
    machines: Schema.Array(MachineId),
    deleting: Schema.Boolean,
    pending: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    error: Schema.String,
  }),
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: ({ props: { group, fleet } }) => ({
      name: group?.name ?? "",
      color: group?.color ?? null,
      icon: group?.icon ?? null,
      machines:
        group === null
          ? []
          : fleet.machines.filter(({ groupId }) => groupId === group.id).map(({ id }) => id),
      deleting: false,
      pending: false,
      problem: null,
      error: "",
    }),
    update: {
      Named: ($, { name }) => $.evolve({ name, problem: null }),
      ChoseColor: ($, { color }) => $.evolve({ color }),
      ChoseIcon: ($, { icon }) => $.evolve({ icon }),
      CheckedMachine: ($, { machineId, checked }) =>
        $.evolve({
          machines: (ids) =>
            checked ? [...ids, machineId] : ids.filter((other) => other !== machineId),
        }),
      Submitted: ($) => {
        const { group, fleet } = $.props;
        const { color, icon, machines, pending } = $.model;
        const name = $.model.name.trim();
        const id = group?.id ?? MachineGroupId.make(SecureRandom.uuidV4Unsafe());

        if (pending) {
          return $.model;
        }

        const taken = fleet.groups.some(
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
          change({ _tag: "Save", group: { id, name, color, icon }, machines }),
        );
      },
      AskedToDelete: ($) => $.evolve({ deleting: true, error: "" }),
      KeptGroup: ($) => $.evolve({ deleting: false, error: "" }),
      ConfirmedDelete: ($) =>
        $.props.group === null || $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: "" }).run(
              change({ _tag: "Delete", groupId: $.props.group.id }),
            ),
      Finished: ($, { state }) =>
        state._tag === "Failed"
          ? $.evolve({ pending: false, error: state.message })
          : $.emit($.model.deleting ? Events.Deleted() : Events.Closed()),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, model) => {
      const { group, fleet } = h.props;
      const { name, color, icon, machines, deleting, pending, problem, error } = model;
      const status = h.p.attr("role", "status").class("text-danger").children(error);

      if (deleting && group !== null) {
        const members = fleet.machines.filter(({ groupId }) => groupId === group.id).length;

        return Dialog(h, {
          key: "delete",
          open: true,
          title: `Delete ${group.name}?`,
          onClose: Message.KeptGroup(),
          dismissible: !pending,
          content: [
            h.div.class("space-y-4 text-sm").children(
              h.p(
                members === 0
                  ? "The group is empty."
                  : `Its ${plural(members, "machine")} will stay in your fleet without a group.`,
              ),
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
                  placeholder: "Homelab",
                  maxlength: String(maximumMachineGroupNameLength),
                }),
                ...(problem !== null && { error: problem }),
                onUpdate: (value) => Message.Named({ name: value }),
              }),
              h.fieldset.class("min-w-0").children(
                h.legend.class("mb-2 font-medium").children("Machines"),
                fleet.machines.length === 0
                  ? h.p
                      .class("text-ink-muted")
                      .children("Add a machine first, then choose it here.")
                  : h.ul
                      .class(
                        "max-h-60 overflow-auto overscroll-contain rounded-md border border-line",
                      )
                      .children(
                        fleet.machines.map((machine) => {
                          const current = fleet.groups.find(({ id }) => id === machine.groupId);

                          return h.li.key(machine.id).children(
                            h.label
                              .class(
                                "flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-surface-raised",
                              )
                              .children(
                                h.input
                                  .attr("type", "checkbox")
                                  .disabled(pending)
                                  .checked(machines.includes(machine.id))
                                  .on("change", ({ checked }) =>
                                    Message.CheckedMachine({ machineId: machine.id, checked }),
                                  )
                                  .class("size-4 shrink-0 accent-accent"),
                                MachineArt(h, { key: "art", machine, className: "w-8" }),
                                h.span
                                  .class("min-w-0 flex-1 truncate font-medium")
                                  .children(machineLabel(machine)),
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
                  .class("mt-2 text-ink-muted")
                  .children(
                    "A machine belongs to one group, so choosing one from another group moves it here.",
                  ),
              ),
              GroupColorPicker(h, {
                legend: "Colour",
                value: color,
                disabled: pending,
                onChoose: (value) => Message.ChoseColor({ color: value }),
              }),
              h.fieldset.class("min-w-0").children(
                h.legend.class("font-medium").children("Icon"),
                LazySymbolGrid(h, {
                  props: {
                    selected: icon ?? defaultIcon,
                    suggestions: suggestedIcons,
                    disabled: pending,
                  },
                  onEmit: {
                    ChoseSymbol: ({ name: chosen }) => Message.ChoseIcon({ icon: chosen }),
                  },
                  fallback: ({ _tag }) =>
                    h.p
                      .class("py-6 text-center text-ink-muted")
                      .children(
                        _tag === "Failure"
                          ? "Unable to load the icons. Close this and try again."
                          : "Loading icons…",
                      ),
                }),
              ),
              status,
              h.div.class("flex flex-wrap items-center justify-end gap-3").children(
                group !== null &&
                  Button(h, {
                    tone: "danger",
                    className: "me-auto",
                    disabled: pending,
                    onPress: Message.AskedToDelete(),
                  }).children("Delete group"),
                Button(h, { onPress: Message.Closed(), disabled: pending }).children("Cancel"),
                Button(h, { tone: "primary", type: "submit", disabled: pending }).children(
                  pending ? "Saving…" : group === null ? "Create group" : "Save",
                ),
              ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(ChangeMachineGroup.layer));
