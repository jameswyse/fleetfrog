import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Search, Upload } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { IconArt } from "#/ui/machineIcons/MachineIcon.ts";
import { SymbolGrid } from "#/ui/SymbolGrid.ts";
import { makeTabs } from "#/ui/Tabs.ts";
import { devices, isDeviceName } from "@fleetfrog/protocol/domain/iconCatalogue";
import { MachineIcon, NamedMachineIcon } from "@fleetfrog/protocol/domain/machineIcon";

import { openingIconPicker } from "./LazyIconPicker.ts";

const Source = Schema.Literals(["Devices", "Symbols", "Logos", "Upload"]);

const SourceTabs = makeTabs(Source);

const IconTabsEvents = UiSchema.TaggedEnum({
  Chose: { icon: NamedMachineIcon },
  ChoseImage: { file: Schema.instanceOf(File) },
});

const Message = UiSchema.TaggedEnum({
  ChangedSource: { source: Source },
  Searched: { query: Schema.String },
  Chose: { icon: NamedMachineIcon },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
});

const sources = {
  Device: "Devices",
  Symbol: "Symbols",
  Logo: "Logos",
} as const;

const LogoGrid = Component.lazy("LogoGrid", () =>
  import("./LogoGrid.ts").then((module) => module.LogoGrid),
);

const pictures = Object.keys(devices)
  .filter(isDeviceName)
  .map((name) => ({ icon: { _tag: "Device", name } as const, label: devices[name] }));

export const IconTabs = Html.component({
  name: "IconTabs",
  props: Schema.Struct({
    current: Schema.NullOr(NamedMachineIcon),
    image: Schema.NullOr(Schema.String),
    suggestions: Schema.Array(Schema.String),
    disabled: Schema.Boolean,
  }),
  model: Schema.Struct({ source: Source, query: Schema.String }),
  message: Message,
  events: IconTabsEvents,
}).make({
  init: ({ props }) => ({
    source: props.current ? sources[props.current._tag] : props.image ? "Upload" : "Symbols",
    query: "",
  }),
  update: {
    ChangedSource: ($, { source }) => $.evolve({ source, query: "" }),
    Searched: ($, { query }) => $.evolve({ query }),
    Chose: ($, { icon }) => $.emit(IconTabsEvents.Chose({ icon })),
    ChoseFiles: ($, { files: [file] }) =>
      file === undefined ? $.model : $.emit(IconTabsEvents.ChoseImage({ file })),
  },
  view: (h, { source, query }) => {
    const { current, image, suggestions, disabled } = h.props;
    const needle = query.trim().toLowerCase();

    const pictureGrid = (from: "Devices" | "Logos") => {
      const matches = pictures.filter(({ label }) => label.toLowerCase().includes(needle));

      return [
        h.label
          .class(
            "flex min-h-9 items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-ink-muted focus-within:ring-2 focus-within:ring-accent",
          )
          .children(
            Icon(h, Search),
            h.input
              .class("w-full min-w-0 bg-transparent text-sm text-ink outline-none")
              .attrs({
                type: "search",
                "aria-label": `Search ${from.toLowerCase()}`,
                placeholder: `Search ${from.toLowerCase()}`,
                autocomplete: "off",
              })
              .value(query)
              .on(
                "keydown",
                ({ key, composing }) =>
                  key === "Enter" && !composing ? Message.Searched({ query }) : undefined,
                { preventDefault: true },
              )
              .on("input", ({ value }) => Message.Searched({ query: value })),
          ),
        from === "Logos"
          ? LogoGrid(h, {
              key: "logos-" + query,
              props: { query, current: current?._tag === "Logo" ? current.name : null, disabled },
              fallback: (result) => openingIconPicker(h, result),
              onEmit: ({ name }) => Message.Chose({ icon: MachineIcon.cases.Logo.make({ name }) }),
            })
          : h.fieldset
              .class(
                "mt-3 short:mt-1 grid min-h-0 min-w-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(min(6.25rem,100%),1fr))] content-start gap-1.5 overflow-y-auto p-0.5",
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
                        .disabled(disabled)
                        .checked(current?._tag === icon._tag && current.name === icon.name)
                        .on("change", () => Message.Chose({ icon })),
                      IconArt(h, { key: icon.name, icon, className: "w-15" }),
                      label,
                    ),
                ),
                h.p
                  .attr("role", "status")
                  .class("col-span-full text-ink-muted not-empty:p-3")
                  .children(
                    matches.length === 0 && `No ${from.toLowerCase()} match. Try a shorter word.`,
                  ),
              ),
      ];
    };

    const upload = () =>
      h.label
        .class(
          "relative grid min-h-0 flex-1 overflow-y-auto cursor-pointer content-center justify-items-center gap-2 rounded-xl border border-dashed border-ink-muted p-5 text-center focus-within:border-accent focus-within:outline-2 focus-within:outline-accent hover:bg-fill",
        )
        .children(
          image
            ? h.img.attrs({ src: image, alt: "" }).class("mb-1.5 size-24 rounded-xl object-contain")
            : Icon(h, Upload, "mb-1.5 size-7 text-ink-muted"),
          h.span
            .class("font-medium")
            .children(image ? "Choose a different image" : "Choose an image"),
          h.span
            .attr("id", "icon-image-help")
            .class("text-sm text-ink-muted")
            .children("PNG, JPEG or WebP."),
          h.input
            .class("absolute inset-0 size-full cursor-pointer opacity-0")
            .attrs({
              type: "file",
              accept: "image/png,image/jpeg,image/webp",
              "aria-describedby": "icon-image-help",
            })
            .disabled(disabled)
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
            selected: current?._tag === "Symbol" ? current.name : null,
            suggestions,
            disabled,
          },
          onEmit: ({ name }) => Message.Chose({ icon: MachineIcon.cases.Symbol.make({ name }) }),
        }),
      ],
    };

    return h.div
      .class("flex min-h-56 flex-1 flex-col short:min-h-48 short:max-md:min-h-50")
      .children(
        SourceTabs(h, {
          key: "source",
          fill: true,
          label: "Icon type",
          tabs: Source.literals.map((value) => ({ value, label: value })),
          current: source,
          onChoose: (value) => Message.ChangedSource({ source: value }),
          header: (list) => h.div.class("border-b border-line").children(list),
          content: h.div
            .class("flex min-h-0 flex-1 flex-col pt-3 short:pt-1")
            .children(contents[source]()),
        }),
      );
  },
});
