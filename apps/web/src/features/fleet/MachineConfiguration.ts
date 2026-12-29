import { Schema, Struct } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Select } from "#/ui/Select.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Switch } from "#/ui/TextField.ts";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { isSshName, sshNameDescription } from "@fleetfrog/protocol/domain/sshName";

import { MachineDiskSelect } from "./MachineDiskSelect.ts";
import { MachineIconControl } from "./MachineIconControl.ts";
import { MachineLinksField } from "./MachineLinksField.ts";
import { PurposeSelect } from "./PurposeSelect.ts";
import { MachineChange, SaveMachine } from "./SaveMachine.ts";
import { saveSummary } from "./saveSummary.ts";

const input = Html.ref("display-name", "input");
const sshInput = Html.ref("ssh-name", "input");

const { Group, Purpose, Disk, FleetStats } = MachineChange.cases;

const Saves = Schema.Struct({
  Name: SaveState,
  SshName: SaveState,
  Icon: SaveState,
  Group: SaveState,
  Purpose: SaveState,
  FleetStats: SaveState,
  Links: SaveState,
  Disk: SaveState,
});

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  PressedEnter: {},
  LeftName: {},
  ChangedSshName: { value: Schema.String },
  PressedSshEnter: {},
  LeftSshName: {},
  Chose: { change: Schema.Union([Group, Purpose, Disk, FleetStats]) },
  ChangedSave: { field: Schema.Literals(Struct.keys(Saves.fields)), state: SaveState },
});

const saveChange = (
  { id: machineId }: Machine,
  change: Exclude<MachineChange, { _tag: "Collection" }>,
) =>
  SaveMachine.make({ machineId, change }).pipe(
    finishSaving(({ state }) => Message.ChangedSave({ field: change._tag, state })),
  );

export const MachineConfiguration = Html.component({
  name: "MachineConfiguration",
  props: Schema.Struct({ machine: Machine, fleet: Fleet }),
  model: Schema.Struct({
    name: Schema.NullOr(Schema.String),
    sshName: Schema.NullOr(Schema.String),
    saves: Saves,
  }),
  message: Message,
})
  .make({
    init: () => ({
      name: null,
      sshName: null,
      saves: {
        Name: SaveState.Idle(),
        SshName: SaveState.Idle(),
        Icon: SaveState.Idle(),
        Group: SaveState.Idle(),
        Purpose: SaveState.Idle(),
        FleetStats: SaveState.Idle(),
        Links: SaveState.Idle(),
        Disk: SaveState.Idle(),
      },
    }),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      PressedEnter: ($) => $.run(HtmlCommand.blur(input, () => Component.noop)),
      LeftName: ($) => {
        if ($.model.name === null) {
          return $.model;
        }

        const name = $.model.name.trim();

        return name === ($.props.machine.customName ?? "")
          ? $.evolve({ name: null })
          : $.evolve({ name, saves: { ...$.model.saves, Name: SaveState.Saving() } }).run(
              saveChange($.props.machine, { _tag: "Name", customName: name || null }),
            );
      },
      ChangedSshName: ($, { value }) => $.evolve({ sshName: value }),
      PressedSshEnter: ($) => $.run(HtmlCommand.blur(sshInput, () => Component.noop)),
      LeftSshName: ($) => {
        if ($.model.sshName === null) {
          return $.model;
        }

        const sshName = $.model.sshName || null;

        if (sshName === ($.props.machine.sshName ?? null)) {
          return $.evolve({
            sshName: null,
            saves: { ...$.model.saves, SshName: SaveState.Idle() },
          });
        }

        if (sshName !== null && !isSshName(sshName)) {
          return $.evolve({
            saves: {
              ...$.model.saves,
              SshName: SaveState.Failed({
                message: sshNameDescription,
              }),
            },
          });
        }

        return $.evolve({ saves: { ...$.model.saves, SshName: SaveState.Saving() } }).run(
          saveChange($.props.machine, { _tag: "SshName", sshName }),
        );
      },
      Chose: ($, { change }) =>
        $.evolve({ saves: { ...$.model.saves, [change._tag]: SaveState.Saving() } }).run(
          saveChange($.props.machine, change),
        ),
      ChangedSave: ($, { field, state }) =>
        $.evolve({
          saves: { ...$.model.saves, [field]: state },
          ...(field === "Name" && state._tag === "Saved" && { name: null }),
          ...(field === "SshName" && state._tag === "Saved" && { sshName: null }),
        }),
    },
    view: (h, model) => {
      const { machine, fleet } = h.props;
      const nameId = "name-" + machine.id;
      const sshId = "ssh-name-" + machine.id;
      const groupId = "group-" + machine.id;
      const purposeId = "purpose-" + machine.id;
      const diskId = "disk-" + machine.id;
      const disks = machine.usage?.disks ?? [];
      const saving = (field: keyof typeof Saves.Type) => model.saves[field]._tag === "Saving";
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
              .value(model.name ?? machine.customName ?? "")
              .disabled(saving("Name"))
              .on("input", ({ value }) => Message.ChangedName({ value }))
              .on("blur", Message.LeftName())
              .on("keydown", ({ key, composing }) =>
                key === "Enter" && !composing ? Message.PressedEnter() : undefined,
              ),
          }),
          SettingsRow(h, {
            title: "SSH name",
            description: `Leave blank to use ${machine.info.hostname}.`,
            htmlFor: sshId,
            control: h.input
              .ref(sshInput)
              .attrs({
                id: sshId,
                "aria-describedby": sshId + "-description",
                placeholder: machine.info.hostname,
                autocomplete: "off",
                spellcheck: "false",
              })
              .class(
                "min-h-9 w-64 max-w-full rounded-md border border-line bg-canvas px-2.5 text-sm",
              )
              .value(model.sshName ?? machine.sshName ?? "")
              .disabled(saving("SshName"))
              .on("input", ({ value }) => Message.ChangedSshName({ value }))
              .on("blur", Message.LeftSshName())
              .on("keydown", ({ key, composing }) =>
                key === "Enter" && !composing ? Message.PressedSshEnter() : undefined,
              ),
          }),
          SettingsRow(h, {
            title: "Icon",
            control: MachineIconControl(h, {
              key: "icon",
              props: { machine, trigger: "button" },
              onEmit: (state) => Message.ChangedSave({ field: "Icon", state }),
            }),
          }),
          fleet.groups.length > 0 &&
            SettingsRow(h, {
              title: "Group",
              htmlFor: groupId,
              control: Select(h, {
                className: "w-64 max-w-full",
                element: h.select
                  .attr("id", groupId)
                  .value(machine.groupId ?? "")
                  .disabled(saving("Group"))
                  .on("change", ({ value }) =>
                    Message.Chose({
                      change: {
                        _tag: "Group",
                        groupId: fleet.groups.find((group) => group.id === value)?.id ?? null,
                      },
                    }),
                  ),
                children: [
                  h.option.key("none").attr("value", "").children("No group"),
                  ...fleet.groups.map((group) =>
                    h.option.key(group.id).attr("value", group.id).children(group.name),
                  ),
                ],
              }),
            }),
          SettingsRow(h, {
            title: "Purpose",
            htmlFor: purposeId,
            control: PurposeSelect(h, {
              id: purposeId,
              purpose: machine.purpose,
              disabled: saving("Purpose"),
              onChoose: (purpose) => Message.Chose({ change: { _tag: "Purpose", purpose } }),
            }),
          }),
          SettingsRow(h, {
            title: "Links",
            description: "Everyone signed in can see these links.",
            children: [
              MachineLinksField(h, {
                key: "links",
                props: { machineId: machine.id, links: machine.links },
                onEmit: (state) => Message.ChangedSave({ field: "Links", state }),
              }),
            ],
          }),
          SettingsRow(h, {
            title: "Include in fleet stats",
            description:
              "Turn this off for a virtual machine or container if its host already counts.",
            htmlFor: "include-in-fleet-stats",
            control: Switch(h, {
              id: "include-in-fleet-stats",
              descriptionId: "include-in-fleet-stats-description",
              label: "Include in fleet stats",
              checked: machine.includeInFleetStats,
              disabled: saving("FleetStats"),
              onToggle: (includeInFleetStats) =>
                Message.Chose({ change: { _tag: "FleetStats", includeInFleetStats } }),
            }),
          }),
          disks.length > 1 &&
            SettingsRow(h, {
              title: "Disk use",
              htmlFor: diskId,
              control: MachineDiskSelect(h, {
                id: diskId,
                disks,
                figure: machine.diskFigure,
                disabled: saving("Disk"),
                onChoose: (figure) => Message.Chose({ change: { _tag: "Disk", figure } }),
              }),
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveMachine.layer));
