import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Search, Upload } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { devices, isDeviceName } from "#/ui/machineIcons/devices.ts";
import { isLogoName, logos } from "#/ui/machineIcons/logos.ts";
import { IconArt } from "#/ui/machineIcons/MachineIcon.ts";
import { detectedIcon, shownIcon, type ShownIcon } from "#/ui/machineIcons/shownIcon.ts";
import { resizeImage } from "#/ui/resizeImage.ts";
import { SymbolGrid } from "#/ui/SymbolGrid.ts";
import { makeTabs } from "#/ui/Tabs.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineIcon } from "@fleetfrog/protocol/domain/machineIcon";

import { save, SaveState, SaveStatus } from "../settings/SaveState.ts";

import type { MachineIconChoice } from "@fleetfrog/protocol/domain/machineIcon";

const Source = Schema.Literals(["Devices", "Symbols", "Logos", "Upload"]);

const SourceTabs = makeTabs(Source);

const NamedIcon = Schema.Union([
  MachineIcon.cases.Device,
  MachineIcon.cases.Symbol,
  MachineIcon.cases.Logo,
]);

const Change = Schema.TaggedUnion({
  Choose: { icon: Schema.NullOr(NamedIcon) },
  Upload: { file: Schema.instanceOf(File) },
});

export const MachineIconPickerEvents = UiSchema.TaggedEnum({ Closed: {} });

const Message = UiSchema.TaggedEnum({
  ChangedSource: { source: Source },
  Searched: { query: Schema.String },
  Chose: { icon: Schema.NullOr(NamedIcon) },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  FinishedSave: { state: SaveState },
  PressedDone: {},
});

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
        change._tag === "Choose"
          ? submit(machineId, change.icon)
          : Effect.tryPromise(() => resizeImage(change.file, "contain")).pipe(
              Effect.orElseSucceed(() => null),
              Effect.flatMap((image) =>
                image === null
                  ? Effect.succeed(
                      SaveState.Failed({
                        message:
                          "Not saved. Choose a PNG, JPEG or WebP image this browser can open.",
                      }),
                    )
                  : submit(machineId, { _tag: "Upload", image }),
              ),
            );
    }),
  );
}

const suggestions = [
  "server",
  "laptop",
  "monitor",
  "pc-case",
  "hard-drive",
  "database",
  "cpu",
  "gpu",
  "memory-stick",
  "circuit-board",
  "microchip",
  "router",
  "ethernet-port",
  "network",
  "wifi",
  "cloud",
  "container",
  "box",
  "terminal",
  "code",
  "bot",
  "brain",
  "sparkles",
  "rocket",
  "house",
  "house-wifi",
  "building",
  "briefcase",
  "warehouse",
  "lamp-desk",
  "gamepad-2",
  "joystick",
  "tv",
  "film",
  "music",
  "camera",
  "cctv",
  "printer",
  "shield",
  "lock",
  "archive",
  "download",
  "zap",
  "flame",
  "snowflake",
  "star",
  "heart",
  "ghost",
];

const sources = {
  Device: "Devices",
  Symbol: "Symbols",
  Logo: "Logos",
  Image: "Upload",
} satisfies Record<ShownIcon["_tag"], typeof Source.Type>;

const pictures = {
  Devices: Object.keys(devices)
    .filter(isDeviceName)
    .map((name) => ({ icon: { _tag: "Device", name } as const, label: devices[name].label })),
  Logos: Object.keys(logos)
    .filter(isLogoName)
    .map((name) => ({ icon: { _tag: "Logo", name } as const, label: logos[name] })),
};

export const MachineIconPicker = Html.component({
  name: "MachineIconPicker",
  props: Schema.Struct({ machine: Machine }),
  model: Schema.Struct({
    source: Source,
    query: Schema.String,
    chosen: Schema.NullOr(Schema.Struct({ icon: Schema.NullOr(NamedIcon) })),
    saving: SaveState,
  }),
  message: Message,
  events: MachineIconPickerEvents,
  restore: false,
})
  .make({
    init: ({ props }) => ({
      source: sources[shownIcon(props.machine)._tag],
      query: "",
      chosen: null,
      saving: SaveState.Idle(),
    }),
    update: {
      ChangedSource: ($, { source }) => $.evolve({ source, query: "" }),
      Searched: ($, { query }) => $.evolve({ query }),
      Chose: ($, { icon }) =>
        $.evolve({ chosen: { icon }, saving: SaveState.Saving() }).run(
          Command.map(
            SaveMachineIcon.make({
              machineId: $.props.machine.id,
              change: { _tag: "Choose", icon },
            }),
            (state) => Message.FinishedSave({ state }),
          ),
        ),
      ChoseFiles: ($, { files: [file] }) =>
        file === undefined
          ? $.model
          : $.evolve({ chosen: null, saving: SaveState.Saving() }).run(
              Command.map(
                SaveMachineIcon.make({
                  machineId: $.props.machine.id,
                  change: { _tag: "Upload", file },
                }),
                (state) => Message.FinishedSave({ state }),
              ),
            ),
      FinishedSave: ($, { state }) =>
        state._tag === "Failed"
          ? $.evolve({ saving: state, chosen: null })
          : $.evolve({ saving: state }),
      PressedDone: ($) => $.emit(MachineIconPickerEvents.Closed()),
    },
    view: (h, { source, query, chosen, saving }) => {
      const { machine } = h.props;
      const customIcon = chosen === null ? machine.customIcon : chosen.icon;
      const current = shownIcon({ customIcon, info: machine.info });
      const needle = query.trim().toLowerCase();

      const pictureGrid = (from: keyof typeof pictures) => {
        const matches = pictures[from].filter(({ label }) => label.toLowerCase().includes(needle));

        return [
          h.label
            .class(
              "flex min-h-9 items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-ink-muted focus-within:ring-2 focus-within:ring-accent",
            )
            .children(
              Icon(h, Search),
              h.input
                .class("w-full min-w-0 bg-transparent text-base text-ink outline-none sm:text-sm")
                .attrs({
                  type: "search",
                  "aria-label": `Search ${from.toLowerCase()}`,
                  placeholder: `Search ${from.toLowerCase()}`,
                  autocomplete: "off",
                })
                .value(query)
                .on("input", ({ value }) => Message.Searched({ query: value })),
            ),
          h.fieldset
            .class(
              "mt-3 grid h-[min(23rem,44dvh)] grid-cols-[repeat(auto-fill,minmax(6.25rem,1fr))] content-start gap-1.5 overflow-y-auto overscroll-contain p-0.5",
            )
            .children(
              h.legend.class("sr-only").children(from),
              matches.map(({ icon, label }) =>
                h.label
                  .key(icon.name)
                  .class(
                    "relative grid cursor-pointer content-center justify-items-center gap-1.5 rounded-lg border border-transparent px-1.5 pt-2.5 pb-2 text-center text-xs text-ink-muted hover:bg-fill has-checked:border-accent has-checked:bg-accent-soft has-checked:text-accent-text has-focus-visible:outline-2 has-focus-visible:outline-accent",
                  )
                  .children(
                    h.input
                      .class("sr-only")
                      .attrs({ type: "radio", name: "icon" })
                      .checked(current._tag === icon._tag && current.name === icon.name)
                      .on("change", () => Message.Chose({ icon })),
                    IconArt(h, { key: icon.name, icon, className: "w-15" }),
                    label,
                  ),
              ),
              h.p
                .attr("role", "status")
                .class("col-span-full p-3 text-ink-muted empty:hidden")
                .children(
                  matches.length === 0 && `No ${from.toLowerCase()} match. Try a shorter word.`,
                ),
            ),
        ];
      };

      const upload = () =>
        h.label
          .class(
            "relative grid h-[calc(min(23rem,44dvh)+3rem)] cursor-pointer content-center justify-items-center gap-2 rounded-xl border border-dashed border-ink-muted p-5 text-center focus-within:border-accent focus-within:outline-2 focus-within:outline-accent hover:bg-fill",
          )
          .children(
            current._tag === "Image"
              ? IconArt(h, { key: "upload", icon: current, className: "mb-1.5 w-30" })
              : Icon(h, Upload, "mb-1.5 size-7 text-ink-muted"),
            h.span
              .class("font-medium")
              .children(current._tag === "Image" ? "Choose a different image" : "Choose an image"),
            h.span
              .attr("id", "machine-image-help")
              .class("text-sm text-ink-muted")
              .children("PNG, JPEG or WebP. A transparent background looks best."),
            h.input
              .class("absolute inset-0 size-full cursor-pointer opacity-0")
              .attrs({
                type: "file",
                accept: "image/png,image/jpeg,image/webp",
                "aria-describedby": "machine-image-help",
              })
              .value("")
              .on("change", ({ files }) => Message.ChoseFiles({ files })),
          );

      const contents = {
        Devices: () => pictureGrid("Devices"),
        Logos: () => pictureGrid("Logos"),
        Upload: () => [upload()],
        Symbols: () => [
          SymbolGrid(h, {
            props: {
              selected: current._tag === "Symbol" ? current.name : null,
              suggestions,
              disabled: false,
            },
            onEmit: ({ name }) => Message.Chose({ icon: MachineIcon.cases.Symbol.make({ name }) }),
          }),
        ],
      };

      return h.div.children(
        SourceTabs(h, {
          key: "source",
          label: "Icon type",
          tabs: Source.literals.map((value) => ({ value, label: value })),
          current: source,
          onChoose: (value) => Message.ChangedSource({ source: value }),
          header: (list) => h.div.class("border-b border-line").children(list),
          content: h.div
            .class("min-h-[calc(min(23rem,44dvh)+3.75rem)] pt-3")
            .children(contents[source]()),
        }),
        h.div.class("mt-4 flex flex-wrap items-center justify-between gap-3").children(
          customIcon === null
            ? h.p.class("text-sm text-ink-muted").children("Matched to this machine automatically.")
            : Button(h, { onPress: Message.Chose({ icon: null }) }).children(
                IconArt(h, {
                  key: "detected",
                  icon: detectedIcon(machine.info),
                  className: "w-6",
                }),
                "Match to this machine",
              ),
          h.div
            .class("ms-auto flex items-center gap-3")
            .children(
              SaveStatus(h, { state: saving }),
              Button(h, { tone: "primary", onPress: Message.PressedDone() }).children("Done"),
            ),
        ),
      );
    },
  })
  .pipe(Component.provide(SaveMachineIcon.layer));
