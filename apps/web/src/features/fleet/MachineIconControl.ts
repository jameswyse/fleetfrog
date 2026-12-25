import { Effect, Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Pencil } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { resizeImage } from "#/ui/resizeImage.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { NamedMachineIcon } from "@fleetfrog/protocol/domain/machineIcon";

import type { MachineIconChoice } from "@fleetfrog/protocol/domain/machineIcon";

const Change = Schema.TaggedUnion({
  Named: { icon: Schema.NullOr(NamedMachineIcon) },
  Image: { file: Schema.instanceOf(File) },
});

const Message = UiSchema.TaggedEnum({
  PressedChange: {},
  ClosedPicker: {},
  Chose: { change: Change },
  FinishedSave: { state: SaveState },
  ReceivedIcon: {},
});

const LazyIconPicker = Component.lazy("MachineIconPicker", () =>
  import("./MachineIconPicker.ts").then((module) => module.MachineIconPicker),
);

class SaveMachineIcon extends Command.Service<SaveMachineIcon>()("web/SaveMachineIcon", {
  args: { machineId: MachineId, change: Change },
  success: SaveState,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;

      const submit = (machineId: MachineId, icon: MachineIconChoice | null) =>
        save(hub.write((client) => client.SetMachineIcon({ machineId, icon })));

      return ({ machineId, change }) =>
        change._tag === "Named"
          ? submit(machineId, change.icon)
          : resizeImage(change.file, "contain").pipe(
              Effect.matchEffect({
                onFailure: () =>
                  Effect.succeed(
                    SaveState.Failed({
                      message: "Not saved. Choose a PNG, JPEG or WebP image this browser can open.",
                    }),
                  ),
                onSuccess: (image) => submit(machineId, { _tag: "Upload", image }),
              }),
            );
    }),
  );
}

export const MachineIconControl = Html.component({
  name: "MachineIconControl",
  props: Schema.Struct({ machine: Machine, trigger: Schema.Literals(["button", "picture"]) }),
  model: Schema.Struct({
    open: Schema.Boolean,
    chosen: Schema.NullOr(Schema.Struct({ icon: Schema.NullOr(NamedMachineIcon) })),
    pending: Schema.Int,
    saving: SaveState,
  }),
  message: Message,
  events: SaveState,
})
  .make({
    init: () => ({ open: false, chosen: null, pending: 0, saving: SaveState.Idle() }),
    onPropsChange: (props, previous) =>
      Equal.equals(props.machine.customIcon, previous.machine.customIcon)
        ? undefined
        : Message.ReceivedIcon(),
    update: {
      PressedChange: ($) =>
        $.evolve({
          open: true,
          saving: (saving) => ($.model.pending > 0 ? saving : SaveState.Idle()),
        }),
      ClosedPicker: ($) => $.evolve({ open: false }),
      Chose: ($, { change }) => {
        const saving = SaveState.Saving();

        return $.evolve({
          chosen: change._tag === "Named" ? { icon: change.icon } : null,
          pending: $.model.pending + 1,
          saving,
        })
          .run(
            Command.map(SaveMachineIcon.make({ machineId: $.props.machine.id, change }), (state) =>
              Message.FinishedSave({ state }),
            ),
          )
          .emit(saving);
      },
      FinishedSave: ($, { state }) => {
        const pending = $.model.pending - 1;

        return pending > 0
          ? $.evolve({ pending })
          : $.evolve({
              pending,
              saving: state,
              chosen: state._tag === "Failed" ? null : $.model.chosen,
            }).emit(state);
      },
      ReceivedIcon: ($) => ($.model.pending > 0 ? $.model : $.evolve({ chosen: null })),
    },
    view: (h, { open, chosen, saving }) => {
      const machine =
        chosen === null ? h.props.machine : { ...h.props.machine, customIcon: chosen.icon };

      return h.div
        .class("flex shrink-0 items-center gap-3 max-xs:shrink max-xs:flex-wrap")
        .children(
          h.props.trigger === "button"
            ? [
                MachineArt(h, { key: "icon", machine, className: "w-11" }),
                Button(h, { onPress: Message.PressedChange() }).children("Change icon"),
              ]
            : h.button
                .attrs({ type: "button", "aria-label": "Change icon", title: "Change icon" })
                .on("click", Message.PressedChange())
                .class("group/icon relative -m-1 rounded-xl p-1 hover:bg-surface-raised")
                .children(
                  MachineArt(h, {
                    key: "icon",
                    machine,
                    className:
                      "w-14 drop-shadow-[0_2px_3px_rgb(0_0_0/0.18)] sm:w-23 " +
                      (machine.connection._tag === "Online" ? "" : "grayscale"),
                  }),
                  h.span
                    .class(
                      "absolute -end-0.5 -bottom-0.5 grid size-6.5 place-items-center rounded-full border border-line bg-surface-raised opacity-0 group-hover/icon:opacity-100 group-focus-visible/icon:opacity-100",
                    )
                    .children(Icon(h, Pencil, "size-3.5")),
                ),
          Dialog(h, {
            key: "picker",
            title: "Icon for " + machineLabel(machine),
            open,
            onClose: Message.ClosedPicker(),
            content: [
              LazyIconPicker(h, {
                props: { machine, saving },
                onEmit: {
                  Chose: ({ icon }) => Message.Chose({ change: { _tag: "Named", icon } }),
                  ChoseImage: ({ file }) => Message.Chose({ change: { _tag: "Image", file } }),
                  Closed: () => Message.ClosedPicker(),
                },
                fallback: ({ _tag }) =>
                  _tag === "Failure"
                    ? h.p
                        .attr("role", "alert")
                        .class("py-16 text-center text-ink-muted")
                        .children("Unable to load the icons. Close this and try again.")
                    : PanelLoading(h, "Loading icons…", "py-16"),
              }),
            ],
          }),
        );
    },
  })
  .pipe(Component.provide(SaveMachineIcon.layer));
