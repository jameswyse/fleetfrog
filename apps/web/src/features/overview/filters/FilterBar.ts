import { Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ChevronLeft, ListFilter } from "lucide";

import { Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { FilePath } from "@fleetfrog/protocol/domain/history";

import { toolClass } from "../overviewMenus.ts";
import { choiceEditor } from "./choiceEditor.ts";
import { dateEditor } from "./dateEditor.ts";
import { fileEditor } from "./fileEditor.ts";
import { filterChip } from "./filterChip.ts";
import {
  activeFilters,
  FieldId,
  fieldNames,
  FilterChange,
  FilterField,
  type ChoicesField,
} from "./filterFields.ts";
import { fieldInput, firstChoice, Message } from "./filterMessages.ts";
import { badge, countText, lineButton, lineLink } from "./lineControls.ts";
import { shelf } from "./shelf.ts";
import { shortcutButtons } from "./shortcutButtons.ts";

import type { Renderer, View } from "effect/ui";

import type { PageFilter } from "./pageFilters.ts";

const Events = UiSchema.TaggedEnum({
  Changed: { field: FieldId, change: FilterChange },
  Cleared: {},
});

const Status = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  searching: Schema.Boolean,
});

const filterButton = Html.ref("Filters", "button");
const fieldButton = Html.ref("Filter field", "button");

const focus = <Element extends HTMLElement>(ref: Renderer.Ref<Element>) =>
  HtmlCommand.focus(ref, () => Component.noop);

const focusInput = HtmlCommand.focus(fieldInput, () => Component.noop, { preventScroll: true });

const isFilePath = Schema.is(FilePath);

const closed = { open: false, field: null, find: "", path: null, refused: false } as const;

function editor(
  h: Html.H<Message>,
  field: FilterField,
  model: {
    readonly find: string;
    readonly path: string | null;
    readonly refused: boolean;
  },
) {
  switch (field.kind) {
    case "choices":
      return choiceEditor(h, field, model.find);
    case "dates":
      return dateEditor(h, field);
    case "file":
      return fileEditor(h, field, model);
    case "switch":
    case "linked":
      return [];

    default: {
      const _exhaustive: never = field;

      return _exhaustive;
    }
  }
}

const hasShortcuts = (field: FilterField): field is ChoicesField =>
  field.kind === "choices" && field.shortcuts !== null;

const offeredFields = (fields: ReadonlyArray<FilterField>, folded: boolean) =>
  fields.filter((field) => field.kind !== "linked" && (folded || !hasShortcuts(field)));

const Bar = Html.component({
  name: "FilterBar",
  props: Schema.Struct({
    shown: Schema.Boolean,
    status: Status,
    fields: Schema.Array(FilterField),
  }),
  slots: ["search", "actions"],
  model: Schema.Struct({
    open: Schema.Boolean,
    field: Schema.NullOr(FieldId),
    find: Schema.String,
    path: Schema.NullOr(Schema.String),
    refused: Schema.Boolean,
    folded: Schema.Boolean,
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ ...closed, folded: false }),
  onPropsChange: ({ shown }, previous) => (previous.shown && !shown ? Message.Closed() : undefined),
  update: {
    ToggledRow: ($) => {
      const [first] = offeredFields($.props.fields, $.model.folded);

      return $.model.open || first === undefined
        ? $.evolve(closed)
        : $.evolve({ ...closed, open: true }).run(focus(fieldButton.at(first.id)));
    },
    Closed: ($) => ($.props.shown ? $.evolve(closed).run(focus(filterButton)) : $.evolve(closed)),
    OpenedField: ($, { field }) =>
      $.evolve({ ...closed, open: true, field })
        .run(focus(firstChoice))
        .run(focusInput),
    LeftField: ($, { field: left }) => {
      const offered = offeredFields($.props.fields, $.model.folded);
      const next = offered.find(({ id }) => id === left) ?? offered[0];

      return next === undefined
        ? $.evolve(closed).run(focus(filterButton))
        : $.evolve({ ...closed, open: true }).run(focus(fieldButton.at(next.id)));
    },
    LeftPanel: ($) => $.evolve(closed),
    Changed: ($, event) => $.emit(Events.Changed(event)),
    Removed: ($, event) => $.emit(Events.Changed(event)).run(focus(filterButton)),
    Cleared: ($) => $.evolve(closed).emit(Events.Cleared()).run(focus(filterButton)),
    Found: ($, { find }) => $.evolve({ find }),
    ClearedFind: ($) => $.evolve({ find: "" }).run(focusInput),
    TypedPath: ($, { path }) => $.evolve({ path, refused: false }),
    EnteredPath: ($, { field, path: typed }) => {
      const path = typed.trim() || null;

      return path === null || isFilePath(path)
        ? $.evolve(closed)
            .emit(Events.Changed({ field, change: { kind: "filed", path } }))
            .run(focus(filterButton))
        : $.evolve({ refused: true }).run(focusInput);
    },
    Folded: ($, { folded }) => $.evolve({ folded }),
  },
  view: (h, model) => {
    const { status, fields } = h.props;
    const { open, folded } = model;
    const active = fields.flatMap(activeFilters);
    const field = fields.find(({ id }) => id === model.field);

    const spaceForChips = status.hint === null ? "@max-[24rem]/page:sr-only" : "max-md:sr-only";
    const shortcuts = fields.find(hasShortcuts);
    const offered = offeredFields(fields, folded);

    const clearAll = (className = "") =>
      active.length > 0 &&
      h.button
        .key("clear")
        .attr("type", "button")
        .on("click", Message.Cleared())
        .class(`${lineLink} ${className}`)
        .children("Clear all");

    const done = h.button
      .key("done")
      .attr("type", "button")
      .on("click", Message.Closed())
      .class(lineLink + " ms-auto max-xs:hidden")
      .children("Done");

    const fieldChoice = (candidate: FilterField) => {
      const { id } = candidate;
      const { label, icon } = fieldNames[id];
      const chosen = activeFilters(candidate).length;

      const button = h.button
        .key(id)
        .ref(fieldButton.at(id))
        .class(
          lineButton +
            (chosen > 0 && candidate.kind !== "switch"
              ? " border-accent/50 bg-accent-soft hover:bg-accent-soft"
              : ""),
        )
        .children(
          Icon(h, icon),
          label,
          candidate.kind === "switch"
            ? countText(h, candidate.count)
            : chosen > 0 && badge(h, chosen),
        );

      return candidate.kind === "switch"
        ? button
            .attrs({ type: "button", "aria-pressed": candidate.on ? "true" : "false" })
            .on(
              "click",
              Message.Changed({ field: id, change: { kind: "switched", on: !candidate.on } }),
            )
        : button
            .attrs({
              type: "button",
              "aria-label": chosen > 0 ? `${label}, ${chosen} active` : undefined,
            })
            .on("click", Message.OpenedField({ field: id }));
    };

    const line =
      field !== undefined
        ? [
            h.button
              .key("back")
              .attrs({
                type: "button",
                "aria-label": `${fieldNames[field.id].label}, back to all filters`,
              })
              .on("click", Message.LeftField({ field: field.id }))
              .class(lineLink + " ps-1")
              .children(
                Icon(h, ChevronLeft, "rtl:-scale-x-100"),
                h.span.class("max-xs:sr-only").children(fieldNames[field.id].label),
              ),
            ...editor(h, field, model),
            field.kind !== "file" && done,
          ]
        : open
          ? [
              shelf(h, { key: "fields", label: "Filter by", children: offered.map(fieldChoice) }),
              clearAll("max-md:hidden"),
              done,
            ]
          : active.length > 0 && [
              shelf(h, {
                key: "active",
                label: "Active filters",
                children: [
                  status.hint !== null &&
                    h.span
                      .key("hint")
                      .attr("aria-hidden", "true")
                      .class("w-36 shrink-0 text-xs text-ink-muted md:hidden")
                      .children(status.hint),
                  ...active.map((item) => filterChip(h, item)),
                  clearAll("@min-[19rem]/page:hidden"),
                ],
              }),
              clearAll("max-xs:hidden"),
            ];

    return h.div
      .class("space-y-2")
      .attr("data-filter-bar", "")
      .children(
        h.div
          .key("toolbar")
          .class("flex items-center gap-2 max-xs:flex-wrap")
          .children(
            h.div
              .key("lead")
              .class("relative flex min-w-0 flex-1 items-center gap-2 max-xs:basis-full")
              .children(
                shortcuts !== undefined &&
                  h.div
                    .key("shortcuts")
                    .attr("inert", folded ? "" : undefined)
                    .class(
                      folded
                        ? "invisible absolute inset-y-0 start-0 end-42 overflow-hidden xl:end-58"
                        : "min-w-0 flex-1",
                    )
                    .onMount(
                      watchOverflow().pipe(Mount.map((value) => Message.Folded({ folded: value }))),
                    )
                    .children(shortcutButtons(h, shortcuts)),
                h.div
                  .key("search")
                  .class(
                    shortcuts !== undefined && !folded
                      ? "w-40 shrink-0 xl:w-56"
                      : "min-w-0 flex-1 md:max-w-104",
                  )
                  .children(h.slots.search),
              ),
            h.button
              .key("filters")
              .ref(filterButton)
              .attrs({
                type: "button",
                "aria-label": active.length > 0 ? `Filters, ${active.length} active` : "Filters",
                "aria-expanded": open ? "true" : "false",
                title: "Filters",
              })
              .on("click", Message.ToggledRow())
              .class(toolClass(open || active.length > 0) + " min-w-9 justify-center md:px-2")
              .children(
                Icon(h, ListFilter),
                active.length > 0 && badge(h, active.length, "absolute -end-1.5 -top-1.5"),
              ),
            h.slots.actions,
          ),
        h.div
          .key("line")
          .class("relative flex h-9 items-center gap-2 max-md:h-11 max-md:gap-1")
          .on(
            "keydown",
            ({ key, composing }) =>
              open && key === "Escape" && !composing ? Message.Closed() : undefined,
            { preventDefault: true },
          )
          .children(
            h.p
              .key("status")
              .attr("role", "status")
              .class(
                open
                  ? "sr-only"
                  : `shrink-0 text-sm text-ink-muted tabular-nums max-md:me-1 ${active.length > 0 ? spaceForChips : ""}`,
              )
              .children(
                status.searching
                  ? h.span
                      .key("searching")
                      .class("appears-late flex items-center gap-2")
                      .children(Spinner(h), "Searching…")
                  : [
                      status.hint ?? status.text,
                      status.note !== null && h.span.class("sr-only").children(` ${status.note}`),
                    ],
              ),
            line,
          ),
      );
  },
});

export function FilterBar<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly shown: boolean;
    readonly status: typeof Status.Type;
    readonly filters: ReadonlyArray<PageFilter<M> | false>;
    readonly search: View.Content<M, R>;
    readonly actions: View.Children<M, R>;
    readonly onClear: M;
  },
) {
  const { key, shown, status, search, actions, onClear } = options;

  const filters = options.filters
    .filter((filter) => filter !== false)
    .filter(
      ({ field }) =>
        field.kind !== "choices" || field.options.length > 0 || field.chosen.length > 0,
    );

  return Bar(h, {
    key,
    props: { shown, status, fields: filters.map(({ field }) => field) },
    slots: { search, actions },
    onEmit: {
      Changed: ({ field, change }) =>
        filters.find((filter) => filter.field.id === field)?.onChange(change),
      Cleared: () => onClear,
    },
  });
}
