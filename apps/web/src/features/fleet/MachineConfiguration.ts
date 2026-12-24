import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { MachineDiskField } from "./MachineDiskField.ts";
import { MachineGroupField } from "./MachineGroupField.ts";
import { MachineIconControl } from "./MachineIconControl.ts";
import { RepositoryFolders } from "./RepositoryFolders.ts";
import { afterReport, latest } from "./submittedValues.ts";

const Field = Schema.Literals(["name", "icon", "group", "disk", "roots", "archive"]);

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
  disk: SaveState,
  roots: SaveState,
  archive: SaveState,
});

function status(saves: typeof Saves.Type) {
  const values = Object.values(saves);

  return (
    values.find((state) => state._tag === "Failed") ??
    values.find((state) => state._tag === "Saving") ??
    values.find((state) => state._tag === "Saved") ??
    SaveState.Idle()
  );
}

export const MachineConfiguration = Html.component({
  name: "MachineConfiguration",
  props: Schema.Struct({ machine: Machine, fleet: Fleet, receivedAt: Schema.DateTimeUtc }),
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
        disk: SaveState.Idle(),
        roots: SaveState.Idle(),
        archive: SaveState.Idle(),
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
      const diskId = "disk-" + machine.id;
      const disks = machine.usage?.disks ?? [];
      const id = "archive-" + machine.id;
      const computerName = machine.info.prettyName ?? machine.info.hostname;

      const repositoryPaths = fleet.repositories
        .map(({ checkouts }) =>
          checkouts.flatMap(({ machineId, checkout }) =>
            machineId === machine.id ? [checkout.path] : [],
          ),
        )
        .filter((paths) => paths.length > 0);

      return SettingsSection(h, {
        title: "Configuration",
        status: SaveStatus(h, { state: status(model.saves) }),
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
          SettingsRow(h, {
            title: "Repository folders",
            description: "The agent searches up to 5 levels deep.",
            children: [
              RepositoryFolders(h, {
                key: "roots",
                props: { machine, repositoryPaths, receivedAt: h.props.receivedAt },
                onEmit: (state) => Message.ChangedSave({ field: "roots", state }),
              }),
            ],
          }),
          SettingsRow(h, {
            title: "Archive folder",
            description: "Leave blank to turn off archiving.",
            htmlFor: id,
            children: [
              ArchiveFolderField(h, {
                key: "archive",
                props: { machine, id, receivedAt: h.props.receivedAt },
                onEmit: (state) => Message.ChangedSave({ field: "archive", state }),
              }),
            ],
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(RenameMachine.layer));
