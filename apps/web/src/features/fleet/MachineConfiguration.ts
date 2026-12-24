import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { MachineDiskField } from "./MachineDiskField.ts";
import { MachineGroupField } from "./MachineGroupField.ts";
import { MachineIconControl } from "./MachineIconControl.ts";
import { MachineLinksField } from "./MachineLinksField.ts";
import { MachinePurposeField } from "./MachinePurposeField.ts";
import { saveSummary } from "./saveSummary.ts";
import { afterReport, latest } from "./submittedValues.ts";

const Field = Schema.Literals(["name", "icon", "group", "purpose", "links", "disk"]);

const input = Html.ref("display-name", "input");

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ReceivedName: { unchanged: Schema.Boolean },
  PressedEnter: {},
  LeftName: {},
  ChangedSave: { field: Field, state: SaveState },
});

class RenameMachine extends Command.Service<RenameMachine>()("web/RenameMachine", {
  args: { machineId: MachineId, customName: Schema.NullOr(Schema.String) },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (rename) =>
        save(hub.write((client) => client.RenameMachine(rename))).pipe(
          Effect.map((state) => Message.ChangedSave({ field: "name", state })),
        ),
    ),
  );
}

const Saves = Schema.Struct({
  name: SaveState,
  icon: SaveState,
  group: SaveState,
  purpose: SaveState,
  links: SaveState,
  disk: SaveState,
});

export const MachineConfiguration = Html.component({
  name: "MachineConfiguration",
  props: Schema.Struct({ machine: Machine, fleet: Fleet }),
  model: Schema.Struct({
    name: Schema.NullOr(Schema.String),
    submitted: Schema.Array(Schema.String),
    saves: Saves,
  }),
  message: Message,
})
  .make({
    init: () => ({
      name: null,
      submitted: [],
      saves: {
        name: SaveState.Idle(),
        icon: SaveState.Idle(),
        group: SaveState.Idle(),
        purpose: SaveState.Idle(),
        links: SaveState.Idle(),
        disk: SaveState.Idle(),
      },
    }),
    onPropsChange: (props, prev) =>
      Message.ReceivedName({ unchanged: props.machine.customName === prev.machine.customName }),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      ReceivedName: ($, report) =>
        $.evolve({
          submitted: afterReport($.model.submitted, $.props.machine.customName ?? "", {
            unchanged: report.unchanged,
            pending: $.model.saves.name._tag === "Saving" ? 1 : 0,
          }),
        }),
      PressedEnter: ($) => $.run(HtmlCommand.blur(input, () => Component.noop)),
      LeftName: ($) => {
        const { machine } = $.props;

        if ($.model.name === null) {
          return $.model;
        }

        const name = $.model.name.trim();

        return name === latest($.model.submitted, machine.customName ?? "")
          ? $.evolve({ name: null })
          : $.evolve({
              name: null,
              submitted: [...$.model.submitted, name],
              saves: { ...$.model.saves, name: SaveState.Saving() },
            }).run(RenameMachine.make({ machineId: machine.id, customName: name || null }));
      },
      ChangedSave: ($, { field, state }) =>
        $.evolve({
          saves: { ...$.model.saves, [field]: state },
          ...(field === "name" &&
            state._tag === "Failed" && {
              name: $.model.submitted.at(-1) ?? null,
              submitted: $.model.submitted.slice(0, -1),
            }),
        }),
    },
    view: (h, model) => {
      const { machine, fleet } = h.props;
      const nameId = "name-" + machine.id;
      const groupId = "group-" + machine.id;
      const purposeId = "purpose-" + machine.id;
      const diskId = "disk-" + machine.id;
      const disks = machine.usage?.disks ?? [];
      const computerName = machine.info.prettyName ?? machine.info.hostname;

      return SettingsSection(h, {
        title: "Configuration",
        status: SaveStatus(h, { state: saveSummary(model.saves) }),
        children: [
          SettingsRow(h, {
            title: "Display name",
            description: `Leave blank to use ${computerName}.`,
            htmlFor: nameId,
            control: h.input
              .ref(input)
              .attrs({
                id: nameId,
                "aria-describedby": nameId + "-description",
                placeholder: computerName,
                autocomplete: "off",
              })
              .class(
                "min-h-9 w-64 max-w-full rounded-md border border-line bg-canvas px-2.5 text-sm",
              )
              .value(model.name ?? latest(model.submitted, machine.customName ?? ""))
              .disabled(model.saves.name._tag === "Saving")
              .on("input", ({ value }) => Message.ChangedName({ value }))
              .on("blur", Message.LeftName())
              .on("keydown", ({ key, composing }) =>
                key === "Enter" && !composing ? Message.PressedEnter() : undefined,
              ),
          }),
          SettingsRow(h, {
            title: "Icon",
            control: MachineIconControl(h, {
              key: "icon",
              props: { machine, trigger: "button" },
              onEmit: (state) => Message.ChangedSave({ field: "icon", state }),
            }),
          }),
          fleet.groups.length > 0 &&
            SettingsRow(h, {
              title: "Group",
              htmlFor: groupId,
              control: MachineGroupField(h, {
                key: "group",
                props: { id: groupId, machine, groups: fleet.groups },
                onEmit: (state) => Message.ChangedSave({ field: "group", state }),
              }),
            }),
          SettingsRow(h, {
            title: "Purpose",
            htmlFor: purposeId,
            control: MachinePurposeField(h, {
              key: "purpose",
              props: { id: purposeId, machineId: machine.id, purpose: machine.purpose },
              onEmit: (state) => Message.ChangedSave({ field: "purpose", state }),
            }),
          }),
          SettingsRow(h, {
            title: "Links",
            description:
              "Other pages about this machine, such as its monitoring or a runbook. They don't grant access. Leave out credentials.",
            children: [
              MachineLinksField(h, {
                key: "links",
                props: { machineId: machine.id, links: machine.links },
                onEmit: (state) => Message.ChangedSave({ field: "links", state }),
              }),
            ],
          }),
          disks.length > 1 &&
            SettingsRow(h, {
              title: "Disk use",
              description:
                "What Fleet and the chart show for this machine. Earlier readings in the chart don't change.",
              htmlFor: diskId,
              control: MachineDiskField(h, {
                key: "disk",
                props: { id: diskId, machineId: machine.id, disks, figure: machine.diskFigure },
                onEmit: (state) => Message.ChangedSave({ field: "disk", state }),
              }),
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(RenameMachine.layer));
