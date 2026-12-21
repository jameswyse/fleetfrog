import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Check, ChevronDown } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Icon, MachineKindIcon, machineKindLabels } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { Fleet, Machine, machineKind } from "@fleetfrog/protocol/domain/fleet";
import { MachineId, MachineKind } from "@fleetfrog/protocol/domain/machine";

import { SettingsRow, SettingsSection } from "../settings/SettingsSection.ts";
import { afterReport, latest } from "../settings/submittedValues.ts";
import { save, SaveState, SaveStatus } from "../settings/useAutoSave.ts";
import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { RepositoryFolders } from "./RepositoryFolders.ts";

const Field = Schema.Literals(["name", "kind", "roots", "archive"]);

const Change = Schema.TaggedUnion({
  Name: { customName: Schema.NullOr(Schema.String) },
  Kind: { kind: Schema.NullOr(MachineKind) },
});

const input = Html.ref("display-name", "input");

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ReceivedName: { unchanged: Schema.Boolean },
  PressedEnter: {},
  LeftName: {},
  ChangedMenu: { open: Schema.Boolean },
  SelectedKind: { kind: Schema.NullOr(MachineKind) },
  ChangedSave: { field: Field, state: SaveState },
});

class SaveMachine extends Command.Service<SaveMachine>()("web/SaveMachine", {
  args: { machineId: MachineId, change: Change },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, change }) =>
          save(
            hub.request((client) =>
              change._tag === "Name"
                ? client.RenameMachine({ machineId, customName: change.customName })
                : client.SetMachineKind({ machineId, kind: change.kind }),
            ),
          ).pipe(
            Effect.uninterruptible,
            Effect.map((state) =>
              Message.ChangedSave({ field: change._tag === "Name" ? "name" : "kind", state }),
            ),
          ),
    ),
  );
}

function MachineKindPicker(h: Html.H<typeof Message.Type>, machine: Machine, open: boolean) {
  const current = machineKind(machine);
  const detected = machine.info.system?.kind ?? null;

  return Menu(h, {
    key: "kind",
    initialFocus: false,
    label: "Icon: " + machineKindLabels[current],
    open,
    onOpenChange: (value) => Message.ChangedMenu({ open: value }),
    triggerClass:
      "inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-canvas px-3 text-sm hover:bg-surface-raised",
    trigger: [
      MachineKindIcon(h, current, "size-4 text-ink-muted"),
      machineKindLabels[current],
      Icon(h, ChevronDown, "size-4 text-ink-muted"),
    ],
    content: MachineKind.literals.map((kind) =>
      h.button
        .key(kind)
        .attrs({ type: "button", "aria-pressed": kind === current ? "true" : "false" })
        .class(menuItemClass)
        .on("click", Message.SelectedKind({ kind: kind === detected ? null : kind }))
        .children(
          MachineKindIcon(h, kind, "size-4"),
          h.span.class("flex-1").children(machineKindLabels[kind]),
          kind === detected && h.span.class("text-xs text-ink-muted").children("detected"),
          h.span
            .class("grid size-4 place-items-center")
            .children(kind === current && Icon(h, Check, "size-4")),
        ),
    ),
  });
}

const Saves = Schema.Struct({
  name: SaveState,
  kind: SaveState,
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
  restore: false,
  model: Schema.Struct({
    name: Schema.NullOr(Schema.String),
    submitted: Schema.Array(Schema.String),
    open: Schema.Boolean,
    saves: Saves,
  }),
  message: Message,
})
  .make({
    init: () => ({
      name: null,
      submitted: [],
      open: false,
      saves: {
        name: SaveState.Idle(),
        kind: SaveState.Idle(),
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
            }).run(
              SaveMachine.make({
                machineId: machine.id,
                change: { _tag: "Name", customName: name || null },
              }),
            );
      },
      ChangedMenu: ($, { open }) => $.evolve({ open }),
      SelectedKind: ($, { kind }) =>
        $.evolve({ open: false, saves: { ...$.model.saves, kind: SaveState.Saving() } }).run(
          SaveMachine.make({ machineId: $.props.machine.id, change: { _tag: "Kind", kind } }),
        ),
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
            description:
              "Shown instead of the computer's own name, " +
              computerName +
              ". Leave it empty to use that.",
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
            description: "Detected from the hardware unless you choose another.",
            control: MachineKindPicker(h, machine, model.open),
          }),
          SettingsRow(h, {
            title: "Repository folders",
            description:
              "Where the agent looks for repositories. It searches each folder up to 5 levels deep.",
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
            description: "Where archived checkouts go. Leave it empty to turn archiving off.",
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
  .pipe(Component.provide(SaveMachine.layer));
