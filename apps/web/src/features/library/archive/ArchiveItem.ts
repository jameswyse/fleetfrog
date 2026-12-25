import { Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Archive } from "lucide";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  LibraryArchiving,
  longestReason,
  longestTitle,
} from "@fleetfrog/protocol/library/libraryItem";

import { newestFirst } from "../libraryListing.ts";
import { ListItems } from "../libraryQueries.ts";
import { ArchiveChange, ArchiveOutcome, ChangeArchive } from "./ChangeArchive.ts";
import { Replacement, replacementField, ReplacementPicker } from "./ReplacementPicker.ts";

const { item: Id } = LibraryArchiving.fields;

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Reasoned: { reason: Schema.String },
  Typed: { text: Schema.String },
  Picked: { chosen: Schema.NullOr(Replacement) },
  ToggledList: { open: Schema.Boolean },
  Submitted: {},
  Finished: { outcome: ArchiveOutcome },
});

const Events = UiSchema.TaggedEnum({ Archived: {} });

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

export const ArchiveItem = Html.component({
  name: "ArchiveItem",
  props: Schema.Struct({ owner: Schema.String, item: Id }),
  model: Schema.Struct({ draft: Schema.NullOr(Draft) }),
  message: Message,
  events: Events,
  queries: {
    items: {
      query: ListItems,
      dropPrevious: true,
      debounce: "250 millis",
      args: ({ props: { owner }, model: { draft } }) =>
        draft === null
          ? undefined
          : {
              owner,
              text: Redacted.make(
                draft.replacement === null ? draft.text.slice(0, longestTitle) : "",
              ),
              filter: {},
              sort: newestFirst,
            },
    },
  },
})
  .make({
    init: () => ({ draft: null }),
    update: {
      Opened: ($) => $.evolve({ draft: blank }),
      Closed: ($) => $.evolve({ draft: null }),
      Reasoned: ($, { reason }) =>
        $.evolve({ draft: (draft) => draft && { ...draft, reason, problem: null } }),
      Typed: ($, { text }) =>
        $.evolve({
          draft: (draft) =>
            draft && { ...draft, text, replacement: null, unchosen: false, problem: null },
        }),
      Picked: ($, { chosen }) =>
        $.evolve({
          draft: (draft) =>
            draft && {
              ...draft,
              text: chosen?.title ?? "",
              replacement: chosen,
              unchosen: false,
              problem: null,
            },
        }),
      ToggledList: ($, { open }) =>
        $.evolve({ draft: (draft) => draft && { ...draft, listing: open } }),
      Submitted: ($) => {
        const { draft } = $.model;

        if (draft === null) {
          return $.model;
        }

        const { reason, text, replacement } = draft;

        if (replacement === null && text.trim() !== "") {
          return $.evolve({ draft: { ...draft, unchosen: true } }).run(
            HtmlCommand.focus(replacementField, () => Component.noop),
          );
        }

        const archiving = {
          item: $.props.item,
          ...(reason.trim() !== "" && { reason: reason.trim() }),
          ...(replacement !== null && { replacement: replacement.item }),
        };

        return $.evolve({ draft: { ...draft, problem: null } }).run(
          Command.map(
            ChangeArchive.make({
              owner: $.props.owner,
              change: ArchiveChange.Archive({ archiving }),
            }),
            (outcome) => Message.Finished({ outcome }),
          ),
        );
      },
      Finished: ($, { outcome }) =>
        ArchiveOutcome.match(outcome, {
          Changed: () => $.evolve({ draft: null }).emit(Events.Archived()),
          Refused: ({ message }) =>
            $.evolve({ draft: (draft) => draft && { ...draft, problem: message } }),
        }),
    },
    view: (h, { draft }) => {
      const archiving = h.isRunning(ChangeArchive);
      const found = loadedValue(h.queries.items)?.items ?? [];

      return h.div.children(
        Button(h, { tone: "quiet", onPress: Message.Opened() }).children(
          Icon(h, Archive),
          "Archive item",
        ),
        draft !== null &&
          Dialog(h, {
            key: "archive",
            title: "Archive item",
            open: true,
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
                  h.p
                    .attr("role", "alert")
                    .class("text-danger empty:hidden")
                    .children(draft.problem),
                  h.div.class("flex flex-wrap justify-end gap-2").children(
                    Button(h, { tone: "quiet", onPress: Message.Closed() }).children("Cancel"),
                    Button(h, {
                      tone: "primary",
                      type: "submit",
                      disabled: archiving,
                      focusableWhenDisabled: true,
                    }).children("Archive item"),
                  ),
                ),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide([ListItems.layer, ChangeArchive.layer]));
