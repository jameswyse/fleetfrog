import { Effect, Equal, Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Pencil, X } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { TextField } from "#/ui/TextField.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  MachineLink,
  MachineLinks,
  maximumLinkNameLength,
} from "@fleetfrog/protocol/domain/machineLink";

import { afterReport, latest } from "./submittedValues.ts";

const Entry = Schema.Struct({ name: Schema.String, address: Schema.String });
type Entry = typeof Entry.Type;

const Problem = Schema.Struct({
  field: Schema.Literals(["name", "address"]),
  text: Schema.String,
});

const blank: Entry = { name: "", address: "" };

const inputs = {
  name: Html.ref("Link name", "input"),
  address: Html.ref("Link address", "input"),
};

const editButton = Html.ref("Edit link", "button");

const Message = UiSchema.TaggedEnum({
  ChangedEntry: { entry: Entry },
  StartedEditing: { link: MachineLink },
  CancelledEditing: { name: Schema.String },
  SubmittedEntry: {},
  RemovedLink: { name: Schema.String },
  FinishedEntry: { state: SaveState },
  FinishedRemoval: { state: SaveState },
  ReceivedLinks: { unchanged: Schema.Boolean },
});
type Message = typeof Message.Type;

class SetMachineLinks extends Command.Service<SetMachineLinks>()("web/SetMachineLinks", {
  args: { machineId: MachineId, links: MachineLinks },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (update) => save(hub.write((client) => client.SetMachineLinks(update))),
    ),
  );
}

const Model = Schema.Struct({
  entry: Entry,
  editing: Schema.NullOr(Schema.String),
  problem: Schema.NullOr(Problem),
  submitted: Schema.Array(MachineLinks),
  saving: Schema.Boolean,
});

const readName = Schema.decodeOption(MachineLink.fields.name);
const readAddress = Schema.decodeOption(MachineLink.fields.address);

function readEntry(entry: Entry, others: MachineLinks): MachineLink | typeof Problem.Type {
  const name = readName(entry.name);
  const address = readAddress(entry.address);

  if (Option.isNone(name)) {
    return { field: "name", text: "Enter a name for the link." };
  }

  if (others.some((link) => link.name === name.value)) {
    return { field: "name", text: `This machine already has a link named ${name.value}.` };
  }

  return Option.isNone(address)
    ? {
        field: "address",
        text: "Enter a full address, such as http://nas.local or https://monitoring.example.com.",
      }
    : { name: name.value, address: address.value };
}

function entryForm(h: Html.H<Message>, { entry, editing, problem, saving }: typeof Model.Type) {
  const field = (name: keyof Entry, label: string, attributes: Record<string, string>) =>
    TextField(h, {
      label,
      name,
      value: entry[name],
      disabled: saving,
      error: problem?.field === name ? problem.text : undefined,
      element: h.input
        .ref(inputs[name])
        .attrs({ autocomplete: "off", spellcheck: "false", ...attributes }),
      onUpdate: (value) => Message.ChangedEntry({ entry: { ...entry, [name]: value } }),
    });

  return h.form
    .attrs({ novalidate: "", "aria-label": editing === null ? "Add a link" : "Edit " + editing })
    .on("submit", Message.SubmittedEntry())
    .class("flex flex-wrap items-start gap-3 px-3 py-3")
    .children(
      h.div.class("min-w-0 flex-1 basis-40").children(
        field("name", "Name", {
          placeholder: "Monitoring",
          maxlength: String(maximumLinkNameLength),
        }),
      ),
      h.div.class("min-w-0 flex-2 basis-64").children(
        field("address", "Address", {
          type: "url",
          autocapitalize: "off",
          placeholder: "https://monitoring.example.com",
        }),
      ),
      h.div.class("flex gap-2 sm:pt-6.5").children(
        Button(h, { type: "submit", disabled: saving }).children(
          editing === null ? "Add link" : "Save",
        ),
        editing !== null &&
          Button(h, {
            tone: "quiet",
            disabled: saving,
            onPress: Message.CancelledEditing({ name: editing }),
          }).children("Cancel"),
      ),
    );
}

function row(h: Html.H<Message>, link: MachineLink, saving: boolean) {
  const { name, address } = link;

  const iconButton =
    "grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised";

  return h.div.class("flex min-h-11 items-center gap-1 px-3 py-1.5 text-sm").children(
    h.span
      .class("min-w-0 grow")
      .children(
        h.span.class("block wrap-anywhere").children(name),
        h.span.class("block text-[0.8125rem] wrap-anywhere text-ink-muted").children(address),
      ),
    h.button
      .ref(editButton.at(name))
      .attrs({ type: "button", "aria-label": "Edit " + name, title: "Edit" })
      .disabled(saving)
      .on("click", Message.StartedEditing({ link }))
      .class(iconButton + " hover:text-ink")
      .children(Icon(h, Pencil)),
    h.button
      .attrs({ type: "button", "aria-label": "Remove " + name, title: "Remove" })
      .disabled(saving)
      .on("click", Message.RemovedLink({ name }))
      .class(iconButton + " hover:text-danger")
      .children(Icon(h, X)),
  );
}

export const MachineLinksField = Html.component({
  name: "MachineLinksField",
  props: Schema.Struct({ machineId: MachineId, links: MachineLinks }),
  model: Model,
  message: Message,
  events: SaveState,
})
  .make({
    init: () => ({ entry: blank, editing: null, problem: null, submitted: [], saving: false }),
    onPropsChange: ({ links }, previous) =>
      Message.ReceivedLinks({ unchanged: Equal.equals(links, previous.links) }),
    update: ($, message) => {
      const { machineId } = $.props;
      const { editing } = $.model;
      const links = latest($.model.submitted, $.props.links);

      const submit = (next: MachineLinks, finished: (result: { state: SaveState }) => Message) =>
        $.evolve({ submitted: [...$.model.submitted, next], saving: true })
          .run(
            Command.map(SetMachineLinks.make({ machineId, links: next }), (state) =>
              finished({ state }),
            ),
          )
          .emit(SaveState.Saving());

      return Message.match(message, {
        ChangedEntry: ({ entry }) => $.evolve({ entry, problem: null }),
        StartedEditing: ({ link }) =>
          $.evolve({ entry: link, editing: link.name, problem: null }).run(
            HtmlCommand.focus(inputs.name, () => Component.noop),
          ),
        CancelledEditing: ({ name }) =>
          $.evolve({ entry: blank, editing: null, problem: null }).run(
            HtmlCommand.focus(editButton.at(name), () => Component.noop),
          ),
        SubmittedEntry: () => {
          const read = readEntry(
            $.model.entry,
            links.filter(({ name }) => name !== editing),
          );

          if ("field" in read) {
            return $.evolve({ problem: read }).run(
              HtmlCommand.focus(inputs[read.field], () => Component.noop),
            );
          }

          return submit(
            links.some(({ name }) => name === editing)
              ? links.map((link) => (link.name === editing ? read : link))
              : [...links, read],
            Message.FinishedEntry,
          );
        },
        RemovedLink: ({ name: removed }) =>
          submit(
            links.filter(({ name }) => name !== removed),
            Message.FinishedRemoval,
          ),
        FinishedEntry: ({ state }) => {
          if (state._tag === "Failed") {
            return $.evolve({ submitted: $.model.submitted.slice(0, -1), saving: false }).emit(
              state,
            );
          }

          const saved = $.evolve({ entry: blank, editing: null, saving: false }).emit(state);

          return editing === null
            ? saved.run(HtmlCommand.focus(inputs.name, () => Component.noop))
            : saved.run(
                HtmlCommand.focus(editButton.at($.model.entry.name.trim()), () => Component.noop),
              );
        },
        FinishedRemoval: ({ state }) =>
          $.evolve({
            submitted: state._tag === "Failed" ? $.model.submitted.slice(0, -1) : $.model.submitted,
            saving: false,
          })
            .emit(state)
            .run(HtmlCommand.focus(inputs.name, () => Component.noop)),
        ReceivedLinks: ({ unchanged }) =>
          $.evolve({
            submitted: afterReport($.model.submitted, $.props.links, {
              unchanged,
              pending: $.model.saving ? 1 : 0,
            }),
          }),
      });
    },
    view: (h, model) => {
      const { submitted, saving } = model;
      const links = latest(saving ? submitted.slice(0, -1) : submitted, h.props.links);
      const form = entryForm(h, model);
      const editingRow = links.some(({ name }) => name === model.editing);

      return h.div
        .class("rounded-lg border border-line")
        .children(
          links.length > 0 &&
            h.ul
              .class("divide-y divide-line")
              .children(
                links.map((link) =>
                  h.li
                    .key(link.name)
                    .children(link.name === model.editing ? form : row(h, link, saving)),
                ),
              ),
          !editingRow && h.div.class(links.length > 0 ? "border-t border-line" : "").children(form),
        );
    },
  })
  .pipe(Component.provide(SetMachineLinks.layer));
