import { Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  LibraryArchiving,
  longestReason,
  longestTitle,
} from "@fleetfrog/protocol/library/libraryItem";

import { Change, Organize } from "../browse/organize.ts";
import { newestFirst } from "../libraryListing.ts";
import { ListItems } from "../libraryQueries.ts";
import { ArchiveChange, ArchiveOutcome, ChangeArchive } from "./ChangeArchive.ts";
import { Replacement, replacementField, ReplacementPicker } from "./ReplacementPicker.ts";

const { item: Id } = LibraryArchiving.fields;

const Message = UiSchema.TaggedEnum({
  Closed: {},
  Reasoned: { reason: Schema.String },
  Typed: { text: Schema.String },
  Picked: { chosen: Schema.NullOr(Replacement) },
  ToggledList: { open: Schema.Boolean },
  Submitted: {},
  Finished: { outcome: ArchiveOutcome },
});

const Events = UiSchema.TaggedEnum({ Closed: {}, Archived: {} });

const Draft = Schema.Struct({
  reason: Schema.String,
  text: Schema.String,
  replacement: Schema.NullOr(Replacement),
  listing: Schema.Boolean,
  unchosen: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
});

const blank: typeof Draft.Type = {
  reason: "",
  text: "",
  replacement: null,
  listing: false,
  unchosen: false,
  problem: null,
};

export const ArchiveItemDialog = Html.component({
  name: "ArchiveItemDialog",
  props: Schema.Struct({
    owner: Schema.String,
    item: Id,
    folder: Schema.optionalKey(Schema.Boolean),
    subject: Schema.optionalKey(Schema.String),
  }),
  model: Draft,
  message: Message,
  events: Events,
  queries: {
    items: {
      query: ListItems,
      dropPrevious: true,
      debounce: "250 millis",
      args: ({ props: { owner }, model: { text, replacement } }) => ({
        owner,
        text: Redacted.make(replacement === null ? text.slice(0, longestTitle) : ""),
        filter: {},
        sort: newestFirst,
      }),
    },
  },
})
  .make({
    init: () => blank,
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      Reasoned: ($, { reason }) => $.evolve({ reason, problem: null }),
      Typed: ($, { text }) => $.evolve({ text, replacement: null, unchosen: false, problem: null }),
      Picked: ($, { chosen }) =>
        $.evolve({
          text: chosen?.title ?? "",
          replacement: chosen,
          unchosen: false,
          problem: null,
        }),
      ToggledList: ($, { open }) => $.evolve({ listing: open }),
      Submitted: ($) => {
        const { owner, item } = $.props;
        const { reason, text, replacement } = $.model;

        if (replacement === null && text.trim() !== "") {
          return $.evolve({ unchosen: true }).run(
            HtmlCommand.focus(replacementField, () => Component.noop),
          );
        }

        const archiving = {
          item,
          ...(reason.trim() !== "" && { reason: reason.trim() }),
          ...(replacement !== null && { replacement: replacement.item }),
        };

        if ($.props.folder) {
          const { item: id, ...details } = archiving;

          return $.evolve({ problem: null }).run(
            Command.map(
              Organize.make({
                owner,
                action: Change.Apply({ steps: [{ _tag: "Archive", id, ...details }] }),
              }),
              (outcome) =>
                Message.Finished({
                  outcome:
                    outcome._tag === "Changed"
                      ? ArchiveOutcome.Changed()
                      : ArchiveOutcome.Refused({
                          message: outcome._tag === "Failed" ? outcome.problem : outcome.message,
                        }),
                }),
            ),
          );
        }

        return $.evolve({ problem: null }).run(
          Command.map(
            ChangeArchive.make({ owner, change: ArchiveChange.Archive({ archiving }) }),
            (outcome) => Message.Finished({ outcome }),
          ),
        );
      },
      Finished: ($, { outcome }) =>
        ArchiveOutcome.match(outcome, {
          Changed: () => $.emit(Events.Archived()),
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, draft) => {
      const archiving = h.isRunning(ChangeArchive) || h.isRunning(Organize);
      const found = loadedValue(h.queries.items)?.items ?? [];

      return Dialog(h, {
        key: "archive",
        title: "Archive item",
        subject: h.props.subject,
        open: true,
        dismissible: !archiving,
        onClose: Message.Closed(),
        content: [
          h.form
            .on("submit", Message.Submitted())
            .class("space-y-4 text-sm")
            .children(
              h.p.children("Lists and searches leave it out until you restore it."),
              ReplacementPicker(h, {
                items: found.filter(({ item }) => item !== h.props.item),
                searching: h.queries.items.waiting || AsyncResult.isInitial(h.queries.items),
                chosen: draft.replacement,
                text: draft.text,
                unchosen: draft.unchosen,
                failed: AsyncResult.isFailure(h.queries.items),
                open: draft.listing,
                onOpenChange: (open) => Message.ToggledList({ open }),
                onType: (text) => Message.Typed({ text }),
                onPick: (picked) =>
                  Message.Picked({
                    chosen: picked && { item: picked.item, title: picked.title },
                  }),
              }),
              TextField(h, {
                label: "Reason (optional)",
                name: "reason",
                element: h.input.attrs({
                  maxlength: String(longestReason),
                  autocomplete: "off",
                  dir: "auto",
                }),
                value: draft.reason,
                onUpdate: (reason) => Message.Reasoned({ reason }),
              }),
              h.p.attr("role", "alert").class("text-danger empty:hidden").children(draft.problem),
              h.div.class("flex flex-wrap justify-end gap-2").children(
                Button(h, {
                  tone: "quiet",
                  disabled: archiving,
                  onPress: Message.Closed(),
                }).children("Cancel"),
                Button(h, {
                  tone: "primary",
                  type: "submit",
                  disabled: archiving,
                  focusableWhenDisabled: true,
                }).children("Archive item"),
              ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide([ListItems.layer, ChangeArchive.layer, Organize.layer]));
