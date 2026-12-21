import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { Fleet, Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { save, SaveState, SaveStatus } from "../settings/SaveState.ts";
import { SettingsRow, SettingsSection } from "../settings/SettingsSection.ts";
import { afterReport, latest } from "../settings/submittedValues.ts";
import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { RepositoryFolders } from "./RepositoryFolders.ts";

const Field = Schema.Literals(["name", "roots", "archive"]);

const input = Html.ref("display-name", "input");

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ReceivedName: { unchanged: Schema.Boolean },
  PressedEnter: {},
  LeftName: {},
  PressedChangeIcon: {},
  ClosedIconPicker: {},
  ChangedSave: { field: Field, state: SaveState },
});

const LazyIconPicker = Component.lazy("MachineIconPicker", () =>
  import("./MachineIconPicker.ts").then((module) => module.MachineIconPicker),
);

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
    choosingIcon: Schema.Boolean,
    saves: Saves,
  }),
  message: Message,
})
  .make({
    init: () => ({
      name: null,
      submitted: [],
      choosingIcon: false,
      saves: {
        name: SaveState.Idle(),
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
      PressedChangeIcon: ($) => $.evolve({ choosingIcon: true }),
      ClosedIconPicker: ($) => $.evolve({ choosingIcon: false }),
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
            description: "Matched to the hardware unless you choose another.",
            control: h.div.class("flex items-center gap-3").children(
              MachineArt(h, { key: "icon", machine, className: "w-11" }),
              Button(h, { onPress: Message.PressedChangeIcon() }).children("Change icon"),
              Dialog(h, {
                key: "icon-picker",
                title: "Icon for " + machineLabel(machine),
                open: model.choosingIcon,
                onClose: Message.ClosedIconPicker(),
                content: [
                  LazyIconPicker(h, {
                    props: { machine },
                    onEmit: { Closed: () => Message.ClosedIconPicker() },
                    fallback: ({ _tag }) =>
                      h.p
                        .class("py-16 text-center text-ink-muted")
                        .children(
                          _tag === "Failure"
                            ? "Unable to load the icons. Close this and try again."
                            : "Loading icons…",
                        ),
                  }),
                ],
              }),
            ),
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
  .pipe(Component.provide(RenameMachine.layer));
