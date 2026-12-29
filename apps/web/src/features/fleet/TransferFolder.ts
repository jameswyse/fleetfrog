import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Folder, ArrowUp } from "lucide";

import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Select } from "#/ui/Select.ts";
import { FileResult } from "@fleetfrog/protocol/domain/fileTransfer";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { TransferFiles } from "./TransferFiles.ts";

const Event = UiSchema.TaggedEnum({
  Changed: { folder: Schema.String, names: Schema.Array(Schema.String) },
});

const Message = UiSchema.TaggedEnum({
  Opened: { folder: Schema.String },
  Loaded: { result: FileResult },
  Toggled: { name: Schema.String },
  More: {},
});

const firstPage = 100;

const listed = (
  { machine, owner, receive }: { machine: MachineId; owner: string; receive: boolean },
  folder: string,
) =>
  TransferFiles.make({
    owner,
    request: { _tag: "List", machine, receive, folder },
    poll: false,
  }).pipe(Command.map((result) => Message.Loaded({ result })));

const empty = { result: null, names: [], limit: firstPage };

export const TransferFolder = Html.component({
  name: "TransferFolder",
  props: Schema.Struct({
    machine: MachineId,
    owner: Schema.String,
    receive: Schema.Boolean,
    initial: Schema.Struct({ folder: Schema.String, names: Schema.Array(Schema.String) }),
  }),
  model: Schema.Struct({
    result: Schema.NullOr(FileResult),
    names: Schema.Array(Schema.String),
    limit: Schema.Int,
  }),
  message: Message,
  events: Event,
})
  .make({
    init: ($) =>
      $.set({ ...empty, names: $.props.initial.names }).run(
        listed($.props, $.props.initial.folder || "."),
      ),
    update: {
      Opened: ($, { folder }) =>
        $.set(empty)
          .emit(Event.Changed({ folder: "", names: [] }))
          .run(listed($.props, folder)),
      Loaded: ($, { result }) => {
        const names =
          result._tag === "Listed"
            ? $.model.names.filter((name) => result.entries.some((e) => e.name === name))
            : [];

        return $.evolve({ result, names }).emit(
          Event.Changed({ folder: result._tag === "Listed" ? result.folder : "", names }),
        );
      },
      Toggled: ($, { name }) => {
        const { result, names } = $.model;

        if (result?._tag !== "Listed") {
          return $.model;
        }

        const chosen = names.includes(name) ? names.filter((n) => n !== name) : [...names, name];

        return $.evolve({ names: chosen }).emit(
          Event.Changed({ folder: result.folder, names: chosen }),
        );
      },
      More: ($) => $.evolve({ limit: $.model.limit + firstPage }),
    },
    view: (h, { result, names, limit }) => {
      if (result?._tag === "Failed") {
        return h.div
          .class("space-y-2 text-sm")
          .children(
            h.p.attr("role", "alert").children(result.message),
            Button(h, { onPress: Message.Opened({ folder: "." }) }).children("Try again"),
          );
      }

      if (result?._tag !== "Listed") {
        return h.p.class("py-4 text-sm text-ink-muted").children("Loading folder…");
      }

      const { folder, roots, entries } = result;
      const current = roots.find((r) => folder === r || folder.startsWith(r + "/"));
      const label = (path: string) => path.split("/").at(-1) ?? path;
      const up = folder.split("/").slice(0, -1).join("/");
      const receive = h.props.receive;
      const row = "flex min-h-11 items-center gap-2 px-3 text-sm";

      return h.div.class("overflow-hidden rounded-xl border border-line bg-surface").children(
        h.div
          .class(
            "flex min-h-11 items-center gap-2 border-b border-line bg-fill px-3 py-1 text-sm font-medium",
          )
          .children(
            current !== folder
              ? Button(h, {
                  tone: "quiet",
                  size: "compact",
                  onPress: Message.Opened({ folder: up }),
                })
                  .attr("aria-label", "Up to " + label(up))
                  .children(Icon(h, ArrowUp))
              : Icon(h, Folder),
            roots.length > 1 && folder === current
              ? Select(h, {
                  className: "grow",
                  element: h.select
                    .attr("aria-label", receive ? "Destination folder" : "Source folder")
                    .value(folder)
                    .on("change", ({ value }) => Message.Opened({ folder: value })),
                  children: roots.map((root) =>
                    h.option.key(root).attr("value", root).children(root),
                  ),
                })
              : h.span.attr("title", folder).class("wrap-anywhere").children(folder),
          ),
        h.div.class("max-h-96 divide-y divide-line overflow-y-auto").children(
          entries.length === 0 &&
            h.p
              .class(row + " text-ink-muted")
              .children(receive ? "No subfolders" : "No files to send"),
          entries.slice(0, limit).map(({ name, size }) => {
            const choose = () => Message.Toggled({ name });

            const checkbox = h.input
              .attr("type", "checkbox")
              .attr("aria-label", "Select " + name)
              .checked(names.includes(name))
              .class("size-4 shrink-0 accent-accent")
              .on("change", choose);

            if (size !== null) {
              return h.label
                .key(name)
                .class(row + " cursor-pointer hover:bg-surface-raised")
                .children(
                  checkbox,
                  h.span.class("grow wrap-anywhere").children(name),
                  h.span.class("shrink-0 text-ink-muted").children(formatBytes(size)),
                );
            }

            return h.div
              .key(name)
              .class(row + " hover:bg-surface-raised")
              .children(
                !receive && h.label.class("flex min-h-11 items-center").children(checkbox),
                h.button
                  .class(
                    "flex min-h-11 grow items-center gap-2 text-start wrap-anywhere text-accent-text",
                  )
                  .on("click", () => Message.Opened({ folder: folder + "/" + name }))
                  .children(Icon(h, Folder), name),
              );
          }),
          entries.length > limit &&
            Button(h, { tone: "quiet", onPress: Message.More() }).children("Show more"),
        ),
      );
    },
  })
  .pipe(Component.provide([TransferFiles.layer]));
