import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { File } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { Select } from "#/ui/Select.ts";
import { FileRequest, FileResult } from "@fleetfrog/protocol/domain/fileTransfer";
import { Fleet, Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { allows } from "./machineTabs.ts";
import { TransferFiles } from "./TransferFiles.ts";
import { TransferFolder } from "./TransferFolder.ts";

const selection = { folder: Schema.String, names: Schema.Array(Schema.String) };

const Message = UiSchema.TaggedEnum({
  Selected: { receive: Schema.Boolean, machine: MachineId },
  Changed: { receive: Schema.Boolean, ...selection },
  Requested: { request: FileRequest },
  Answered: { result: FileResult, request: FileRequest },
  Edited: {},
  More: { limit: Schema.Int },
});

const blank = { folder: "", names: [] };
const empty = { source: blank, destination: blank, limit: 100, result: null, waiting: false };

const ask = (owner: string, request: FileRequest, poll = false) =>
  TransferFiles.make({ owner, request, poll }).pipe(
    Command.map((result) => Message.Answered({ result, request })),
  );

const count = (n: number) => n.toLocaleString("en-AU") + " file" + (n === 1 ? "" : "s");
const title = "text-lg font-semibold";
const heading = Html.ref("File transfer", "h2");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

export const SendFiles = Html.component({
  name: "SendFiles",
  props: Schema.Struct({
    fleet: Fleet,
    machine: Machine,
    owner: Schema.String,
    route: AppRoute.subset(["Machine"]),
  }),
  model: Schema.Struct({
    from: Schema.NullOr(MachineId),
    to: Schema.NullOr(MachineId),
    source: Schema.Struct(selection),
    destination: Schema.Struct(selection),
    limit: Schema.Int,
    result: Schema.NullOr(FileResult),
    waiting: Schema.Boolean,
  }),
  message: Message,
})
  .make({
    init: ($) => {
      const { fleet, machine, owner, route } = $.props;
      const { transfer } = route.search;

      const from =
        allows(machine, "send") &&
        (!allows(machine, "receive") ||
          fleet.machines.some((m) => m.id !== machine.id && allows(m, "receive")))
          ? machine.id
          : (fleet.machines.find((m) => m.id !== machine.id && allows(m, "send"))?.id ?? null);

      const to =
        from !== machine.id
          ? machine.id
          : (fleet.machines.find((m) => m.id !== from && allows(m, "receive"))?.id ?? null);

      const init = $.set({ ...empty, from, to, waiting: true });

      return init.run(
        ask(
          owner,
          transfer ? { _tag: "Status", id: transfer } : { _tag: "Active", machine: machine.id },
        ),
      );
    },
    update: {
      Selected: ($, { receive, machine }) => {
        const { from, to } = $.model;
        const other = receive ? from : to;

        if (other && other !== machine) {
          return $.evolve(
            receive ? { to: machine, destination: blank } : { from: machine, source: blank },
          );
        }

        const candidates = $.props.fleet.machines.filter(
          (m) => m.id !== machine && allows(m, receive ? "send" : "receive"),
        );

        const next = candidates.find((m) => m.id === (receive ? to : from)) ?? candidates[0];

        return $.evolve({
          ...empty,
          from: receive ? (next?.id ?? null) : machine,
          to: receive ? machine : (next?.id ?? null),
        });
      },
      Changed: ($, { receive, folder, names }) =>
        $.evolve(receive ? { destination: { folder, names } } : { source: { folder, names } }),
      Requested: ($, { request }) => $.evolve({ waiting: true }).run(ask($.props.owner, request)),
      Answered: ($, { result, request }) => {
        const { owner, route } = $.props;

        if (result._tag === "Idle") {
          return $.evolve({ waiting: false });
        }

        const current = $.model.result;

        const ongoing =
          current?._tag === "Running" ||
          current?._tag === "Reconnecting" ||
          current?._tag === "Cancelling";

        if (request._tag === "Cancel" && ongoing && result._tag === "Cancelling") {
          return $.evolve({ result, waiting: false });
        }

        if (request._tag === "Cancel" && ongoing && result._tag === "Failed") {
          return $.evolve({ waiting: false });
        }

        if (
          request._tag === "Cancel" &&
          ongoing &&
          (result._tag === "Running" || result._tag === "Reconnecting")
        ) {
          return $.model;
        }

        if (request._tag === "Status" && !ongoing && current !== null) {
          return $.model;
        }

        const update = $.evolve({ result, waiting: false });

        if (request._tag === "Review") {
          return update.run(focusHeading);
        }

        if (
          result._tag !== "Running" &&
          result._tag !== "Reconnecting" &&
          result._tag !== "Cancelling"
        ) {
          return update;
        }

        if (!route.search.transfer) {
          return update.run(
            Router.patchSearch(AppRoute, route, { transfer: result.id }).pipe(Command.asNoop),
          );
        }

        return update.run(ask(owner, { _tag: "Status", id: result.id }, true));
      },
      Edited: ($) =>
        $.props.route.search.transfer
          ? $.run(
              Router.patchSearch(AppRoute, $.props.route, { transfer: undefined }).pipe(
                Command.asNoop,
              ),
            )
          : $.evolve($.model.result?._tag === "Review" ? { result: null, limit: 100 } : empty).run(
              focusHeading,
            ),
      More: ($, { limit }) => $.evolve({ limit }),
    },
    view: (h, { from, to, source, destination, waiting, result, limit }) => {
      const { fleet, owner } = h.props;
      const { machines } = fleet;
      const send = (request: FileRequest) => Message.Requested({ request });
      const back = Button(h, { disabled: waiting, onPress: Message.Edited() });
      const summary = "flex flex-wrap items-center justify-between gap-3 text-sm font-medium";
      const section = h.section.class("space-y-4");
      const step = h.h2.ref(heading).attr("tabindex", "-1").class(title);

      if (result?._tag === "Review") {
        const { files, id, total, client, omitted } = result;
        const replacements = files.filter((file) => file.previous !== null);
        const replacing = replacements.length;

        const ordered =
          replacing === 0 ? files : [...replacements, ...files.filter((f) => f.previous === null)];

        const place = (key: MachineId, folder: string) => {
          const machine = machines.find((m) => m.id === key);

          return h.span
            .class("wrap-anywhere")
            .children(machine ? MachineLabel(h, { key, machine }) : key, " ", folder);
        };

        return section.children(
          step.children("Review files"),
          client && h.p.class("text-sm").children("Requested by ", h.strong(client)),
          h.div
            .class("space-y-1 text-sm")
            .children(
              h.p.children("From ", place(result.machine, result.source)),
              h.p.children("To ", place(result.to, result.destination)),
            ),
          h.div
            .class(
              "max-h-96 divide-y divide-line overflow-y-auto rounded-xl border border-line bg-surface",
            )
            .children(
              ordered.slice(0, limit).map(({ path, size, previous }) =>
                h.div
                  .key(path)
                  .class("flex min-h-11 items-center gap-2 px-3 text-sm")
                  .children(
                    Icon(h, File, "text-ink-muted"),
                    h.span.class("grow wrap-anywhere").children(path),
                    previous !== null &&
                      h.span
                        .class("font-medium text-changes")
                        .children("Replaces " + formatBytes(previous)),
                    h.span.class("shrink-0").children(formatBytes(size)),
                  ),
              ),
              files.length > limit &&
                Button(h, {
                  tone: "quiet",
                  onPress: Message.More({ limit: Math.max(limit + 100, replacing) }),
                }).children(limit < replacing ? "Show all replacements to continue" : "Show more"),
            ),
          omitted &&
            h.div.class("space-y-1 text-sm").children(
              h.p
                .class("font-semibold text-changes")
                .children(
                  "Left out " + omitted.count.toLocaleString("en-AU"),
                  omitted.count > omitted.items.length &&
                    " (first " + String(omitted.items.length) + " shown)",
                ),
              h.ul.class("max-h-36 overflow-y-auto").children(
                omitted.items.map(({ path, reason }) =>
                  h.li
                    .key(path)
                    .class("wrap-anywhere")
                    .children(
                      path,
                      " ",
                      h.span.class("text-ink-muted").children("(" + reason + ")"),
                    ),
                ),
              ),
            ),
          replacing > 0 &&
            h.p
              .class("text-sm font-medium text-danger")
              .children(
                "Replaced files are permanently deleted. You can't restore them from Trash.",
              ),
          h.div.class(summary).children(
            count(files.length) + " · " + formatBytes(total),
            h.div.class("flex gap-2").children(
              client
                ? Button(h, {
                    disabled: waiting,
                    onPress: send({ _tag: "Cancel", id }),
                  }).children("Decline")
                : back.children("Back"),
              Button(h, {
                disabled: waiting || limit < replacing,
                tone: replacing ? "danger" : "primary",
                onPress: send({ _tag: "Send", id, replace: replacing > 0 }),
              }).children(replacing ? "Send and replace " + count(replacing) : "Send files"),
            ),
          ),
        );
      }

      if (
        result?._tag === "Running" ||
        result?._tag === "Reconnecting" ||
        result?._tag === "Cancelling"
      ) {
        const { bytes, total, id } = result;

        return section.children(
          h.h2
            .class(title)
            .children(
              result._tag === "Running"
                ? "Sending files"
                : result._tag === "Cancelling"
                  ? "Cancelling…"
                  : "Reconnecting…",
            ),
          h.progress
            .attr("aria-label", "File transfer")
            .attr("max", String(total || 1))
            .attr("value", String(bytes))
            .class("w-full accent-accent"),
          h.div.class(summary).children(
            formatBytes(bytes) + " of " + formatBytes(total),
            Button(h, {
              disabled: waiting || result._tag === "Cancelling",
              onPress: send({ _tag: "Cancel", id }),
            }).children("Cancel"),
          ),
        );
      }

      if (result) {
        return section.children(
          step
            .attr("role", "status")
            .children(
              result._tag === "Complete"
                ? "Sent " + formatBytes(result.total)
                : result._tag === "Failed"
                  ? result.message
                  : "Transfer cancelled",
            ),
          back.children("Choose files"),
        );
      }

      if (waiting && !source.folder) {
        return h.p("Checking transfer…");
      }

      const column = (receive: boolean) => {
        const choices = machines.filter(
          (m) =>
            allows(m, receive ? "receive" : "send") &&
            machines.some(
              (other) => other.id !== m.id && allows(other, receive ? "send" : "receive"),
            ),
        );

        const selected =
          choices.find((m) => m.id === (receive ? to : from)) ??
          machines.find(
            (m) => m.id === (receive ? to : from) && allows(m, receive ? "receive" : "send"),
          );

        const key = receive ? "destination" : "source";
        const label = receive ? "To" : "From";

        if (!selected) {
          return h.p
            .class("text-sm text-ink-muted")
            .children(
              "On another machine, run ",
              h.code
                .class("wrap-anywhere")
                .children(
                  "fleetfrog agent files --join " + (receive ? "--receive" : "--send <folder>"),
                ),
              ".",
            );
        }

        return h.div.class("min-w-0 space-y-2").children(
          h.label.class("flex min-h-9 items-center gap-2 text-sm font-semibold").children(
            label,
            MachineArt(h, { key, machine: selected, className: "w-5" }),
            choices.length <= 1
              ? machineLabel(selected)
              : Select(h, {
                  className: "grow",
                  element: h.select
                    .value(selected.id)
                    .disabled(waiting)
                    .on("change", ({ value }) =>
                      Message.Selected({
                        receive,
                        machine: choices.find((m) => m.id === value)?.id ?? selected.id,
                      }),
                    ),
                  children: choices.map((m) =>
                    h.option.key(m.id).attr("value", m.id).children(machineLabel(m)),
                  ),
                }),
          ),
          TransferFolder(h, {
            key: key + selected.id,
            props: {
              machine: selected.id,
              owner,
              receive,
              initial: receive ? destination : source,
            },
            onEmit: ({ folder, names }) => Message.Changed({ receive, folder, names }),
          }),
        );
      };

      const selected = source.names.length;

      return section.children(
        step.children("Send files"),
        h.div.class("grid gap-4 @2xl:grid-cols-2").children(column(false), column(true)),
        h.div.class(summary).children(
          selected ? String(selected) + " selected" : "Select files or folders to send",
          from &&
            to &&
            Button(h, {
              tone: "primary",
              disabled: waiting || !selected || !destination.folder,
              onPress: send({
                _tag: "Review",
                machine: from,
                to,
                ...source,
                destination: destination.folder,
              }),
            }).children(waiting ? "Checking…" : "Review files"),
        ),
      );
    },
  })
  .pipe(Component.provide([TransferFiles.layer]));
