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
  maximumLinkAddressLength,
  maximumLinkNameLength,
} from "@fleetfrog/protocol/domain/machineLink";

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
  ReceivedLinks: {},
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
  submitted: Schema.NullOr(MachineLinks),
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
    ? { field: "address", text: "Enter an address that starts with http:// or https://." }
    : { name: name.value, address: address.value };
}

function entryForm(
  h: Html.H<Message>,
  { entry, editing, problem }: typeof Model.Type,
  saving: boolean,
) {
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
          maxlength: String(maximumLinkAddressLength),
        }),
      ),
      h.div.class("flex gap-2 sm:pt-6.5").children(
        Button(h, { type: "submit", disabled: saving }).children(editing === null ? "Add" : "Save"),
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
        h.span.class("block text-[13px] wrap-anywhere text-ink-muted").children(address),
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
    init: () => ({ entry: blank, editing: null, problem: null, submitted: null }),
    onPropsChange: ({ links }, previous) =>
      Equal.equals(links, previous.links) ? undefined : Message.ReceivedLinks(),
    update: ($, message) => {
      const { machineId } = $.props;
      const { editing } = $.model;
      const links = $.model.submitted ?? $.props.links;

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

          const submitted = links.some(({ name }) => name === editing)
            ? links.map((link) => (link.name === editing ? read : link))
            : [...links, read];

          return $.evolve({ submitted })
            .run(
              Command.map(SetMachineLinks.make({ machineId, links: submitted }), (state) =>
                Message.FinishedEntry({ state }),
              ),
            )
            .emit(SaveState.Saving());
        },
        RemovedLink: ({ name: removed }) => {
          const submitted = links.filter(({ name }) => name !== removed);

          return $.evolve({ submitted })
            .run(
              Command.map(SetMachineLinks.make({ machineId, links: submitted }), (state) =>
                Message.FinishedRemoval({ state }),
              ),
            )
            .emit(SaveState.Saving());
        },
        FinishedEntry: ({ state }) => {
          if (state._tag === "Failed") {
            return $.evolve({ submitted: null }).emit(state);
          }

          const saved = $.evolve({ entry: blank, editing: null }).emit(state);

          return editing === null
            ? saved.run(HtmlCommand.focus(inputs.name, () => Component.noop))
            : saved.run(
                HtmlCommand.focus(editButton.at($.model.entry.name.trim()), () => Component.noop),
              );
        },
        FinishedRemoval: ({ state }) =>
          $.evolve({ submitted: state._tag === "Failed" ? null : $.model.submitted })
            .emit(state)
            .run(HtmlCommand.focus(inputs.name, () => Component.noop)),
        ReceivedLinks: () => $.evolve({ submitted: null }),
      });
    },
    view: (h, model) => {
      const saving = h.isRunning(SetMachineLinks);
      const links = saving ? h.props.links : (model.submitted ?? h.props.links);
      const form = entryForm(h, model, saving);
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
