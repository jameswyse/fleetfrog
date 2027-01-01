import { Equal, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ChevronLeft, Info, ListFilter } from "lucide";

import { Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { escapeRegion, pageEscape } from "#/ui/pageEscape.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { FilePath } from "@fleetfrog/protocol/domain/history";

import { toolClass } from "../overviewMenus.ts";
import { choiceEditor, isLong } from "./choiceEditor.ts";
import { dateEditor, dateRangeForm, periodPicker } from "./dateEditor.ts";
import { fileEditor } from "./fileEditor.ts";
import { filterChip } from "./filterChip.ts";
import {
  activeFilters,
  DatesField,
  FieldId,
  fieldNames,
  FilterChange,
  FilterField,
  type ChoicesField,
} from "./filterFields.ts";
import {
  customButton,
  DateDraft,
  fieldInput,
  firstChoice,
  lastDayInput,
  Message,
  problemText,
} from "./filterMessages.ts";
import { badge, countText, lineButton, lineLink } from "./lineControls.ts";
import { shelf } from "./shelf.ts";
import { shortcutButtons } from "./shortcutButtons.ts";

import type { Renderer, View } from "effect/ui";

import type { PageFilter } from "./pageFilters.ts";

const Events = UiSchema.TaggedEnum({
  Changed: { field: FieldId, change: FilterChange },
  Cleared: {},
  Opened: { field: Schema.NullOr(FieldId) },
});

const Status = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  searching: Schema.Boolean,
  outdated: Schema.optionalKey(Schema.Boolean),
  separateCount: Schema.optionalKey(Schema.Boolean),
});

const filterButton = Html.ref("Filters", "button");
const fieldButton = Html.ref("Filter field", "button");

const focus = <Element extends HTMLElement>(ref: Renderer.Ref<Element>) =>
  HtmlCommand.focus(ref, () => Component.noop);

const focusInput = HtmlCommand.focus(fieldInput, () => Component.noop, { preventScroll: true });

const isFilePath = Schema.is(FilePath);
const isDay = Schema.is(CalendarDay);

const dayOrNothing = (typed: string) => (isDay(typed) ? typed : undefined);

const closed = {
  open: false,
  field: null,
  find: "",
  path: null,
  draft: null,
  refused: false,
} as const;

const closedEditor = Events.Opened({ field: null });

function datesField(
  {
    fields,
    period,
  }: {
    readonly fields: ReadonlyArray<FilterField>;
    readonly period: DatesField | null;
  },
  id: FieldId | undefined,
) {
  const field = [...fields, ...(period === null ? [] : [period])].find((other) => other.id === id);

  return field?.kind === "dates" ? field : undefined;
}

function editor(
  h: Html.H<Message>,
  field: FilterField,
  model: {
    readonly find: string;
    readonly path: string | null;
    readonly draft: DateDraft | null;
    readonly refused: boolean;
  },
) {
  switch (field.kind) {
    case "choices":
      return choiceEditor(h, field, model.find);
    case "dates":
      return dateEditor(h, field, model.draft);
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

function offeredFields(fields: ReadonlyArray<FilterField>, folded: boolean) {
  const editable = fields.filter(({ kind }) => kind !== "linked");
  const besideShortcuts = editable.filter((field) => !hasShortcuts(field));

  return folded || besideShortcuts.length === 0 ? editable : besideShortcuts;
}

function onlyField(offered: ReadonlyArray<FilterField>) {
  const [first] = offered;

  return offered.length === 1 && first?.kind !== "switch" ? first : undefined;
}

const focusEditor = [focus(firstChoice), focusInput, focus(problemText)];

const EscapeRow = pageEscape("FilterBar/escapeRow", Message.Escaped(), () => true);

const Bar = Html.component({
  name: "FilterBar",
  props: Schema.Struct({
    shown: Schema.Boolean,
    searchable: Schema.Boolean,
    toolbar: Schema.Boolean,
    temporaryShortcuts: Schema.Boolean,
    oneLine: Schema.Boolean,
    grouped: Schema.Boolean,
    navigation: Schema.Boolean,
    status: Status,
    fields: Schema.Array(FilterField),
    period: Schema.NullOr(DatesField),
  }),
  slots: ["search", "grouping", "actions", "navigation"],
  model: Schema.Struct({
    open: Schema.Boolean,
    field: Schema.NullOr(FieldId),
    find: Schema.String,
    path: Schema.NullOr(Schema.String),
    draft: Schema.NullOr(DateDraft),
    refused: Schema.Boolean,
    folded: Schema.Boolean,
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ ...closed, folded: false }),
  onPropsChange: ({ shown, fields, period }, previous) => {
    if (previous.shown && !shown) {
      return Message.Closed();
    }

    const lost = previous.fields.find(
      ({ id, kind }) => kind !== "linked" && fields.every((field) => field.id !== id),
    );

    if (lost) {
      return Message.LeftField({ field: lost.id });
    }

    const changedDates = [...fields, ...(period === null ? [] : [period])].flatMap((field) =>
      field.kind === "dates" && !Equal.equals(field.dates, datesField(previous, field.id)?.dates)
        ? [field.id]
        : [],
    );

    return changedDates.length > 0 ? Message.RebasedDates({ fields: changedDates }) : undefined;
  },
  update: {
    ToggledRow: ($) => {
      const offered = offeredFields($.props.fields, $.model.folded);
      const [first] = offered;
      const only = onlyField(offered);

      if ($.model.open || first === undefined) {
        return $.evolve(closed).emit(closedEditor);
      }

      return only === undefined
        ? $.evolve({ ...closed, open: true }).run(focus(fieldButton.at(first.id)))
        : $.evolve({ ...closed, open: true, field: only.id })
            .emit(Events.Opened({ field: only.id }))
            .run(...focusEditor);
    },
    Closed: ($) => {
      const next = $.evolve(closed).emit(closedEditor);

      return $.props.shown ? next.run(focus(filterButton)) : next;
    },
    Escaped: ($) =>
      $.model.draft === null
        ? $.evolve(closed).emit(closedEditor).run(focus(filterButton))
        : $.evolve({ draft: null, refused: false }).run(focus(customButton)),
    OpenedField: ($, { field }) =>
      $.evolve({ ...closed, open: true, field })
        .emit(Events.Opened({ field }))
        .run(...focusEditor),
    LeftField: ($, { field: left }) => {
      if ($.model.field !== left) {
        return $.model;
      }

      const offered = offeredFields($.props.fields, $.model.folded);
      const next = offered.find(({ id }) => id === left) ?? offered[0];

      return next === undefined
        ? $.evolve(closed).emit(closedEditor).run(focus(filterButton))
        : $.evolve({ ...closed, open: true })
            .emit(closedEditor)
            .run(focus(fieldButton.at(next.id)));
    },
    LeftPanel: ($) => $.evolve(closed).emit(closedEditor),
    Changed: ($, event) => $.evolve({ draft: null, refused: false }).emit(Events.Changed(event)),
    Removed: ($, event) => $.emit(Events.Changed(event)).run(focus(filterButton)),
    Cleared: ($) =>
      $.evolve(closed).emit(closedEditor).emit(Events.Cleared()).run(focus(filterButton)),
    Found: ($, { find }) => $.evolve({ find }),
    ClearedFind: ($) => $.evolve({ find: "" }).run(focusInput),
    TypedPath: ($, { path }) => $.evolve({ path, refused: false }),
    EnteredPath: ($, { field, path: typed }) => {
      const path = typed.trim() || null;

      return path === null || isFilePath(path)
        ? $.evolve(closed)
            .emit(closedEditor)
            .emit(Events.Changed({ field, change: { kind: "filed", path } }))
            .run(focus(filterButton))
        : $.evolve({ refused: true }).run(focusInput);
    },
    ToggledDates: ($, { field: id }) => {
      const field = datesField($.props, id);

      if ($.model.draft !== null || field === undefined) {
        return $.evolve({ draft: null, refused: false });
      }

      const { from = "", to = "" } = field.daysShown;
      const draft = { field: id, from, to };

      return $.model.field === id
        ? $.evolve({ draft, refused: false }).run(focusInput)
        : $.evolve({ ...closed, draft })
            .emit(closedEditor)
            .run(focusInput);
    },
    RebasedDates: ($, { fields }) => {
      const { draft } = $.model;

      if (draft === null || !fields.includes(draft.field)) {
        return $.model;
      }

      const field = datesField($.props, draft.field);
      const { from = "", to = "" } = field?.daysShown ?? {};

      return $.evolve({ draft: { field: draft.field, from, to }, refused: false });
    },
    LeftDates: ($) => $.evolve({ draft: null, refused: false }).run(focus(customButton)),
    TypedDay: ($, { end, day }) =>
      $.model.draft === null
        ? $.model
        : $.evolve({ draft: { ...$.model.draft, [end]: day }, refused: false }),
    AppliedDates: ($) => {
      const { draft } = $.model;

      if (draft === null) {
        return $.model;
      }

      const { field, from, to } = draft;

      if (from !== "" && to !== "" && from > to) {
        return $.evolve({ refused: true }).run(focus(lastDayInput));
      }

      const dates = { from: dayOrNothing(from), to: dayOrNothing(to) };

      return $.evolve({ draft: null, refused: false })
        .emit(Events.Changed({ field, change: { kind: "dated", dates } }))
        .run(focus(customButton));
    },
    Folded: ($, { folded }) => $.evolve({ folded }),
  },
  view: (h, model) => {
    const { status, fields, period, searchable, oneLine, grouped } = h.props;
    const { open, folded, draft, refused } = model;
    const active = fields.flatMap(activeFilters);
    const field = fields.find(({ id }) => id === model.field);

    const shortcuts = fields.find(hasShortcuts);
    const offered = offeredFields(fields, folded);
    const only = onlyField(offered);
    const listed = field?.kind === "choices" && field.problem === null && !isLong(field);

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
      .class(`${lineLink} ms-auto ${oneLine ? "max-md:hidden" : "@max-[27rem]/page:hidden"}`)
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
            field.id !== only?.id &&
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
                  h.span
                    .class(
                      listed
                        ? "@min-[19rem]/page:@max-[24rem]/page:sr-only"
                        : "@max-[24rem]/page:sr-only",
                    )
                    .children(fieldNames[field.id].label),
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
                  ...active.map((item) => filterChip(h, item)),
                  clearAll("@min-[19rem]/page:hidden"),
                ],
              }),
              clearAll("max-xs:hidden"),
            ];

    const counted = searchable && status.hint === null && !status.searching;

    const onTab =
      counted &&
      shortcuts !== undefined &&
      !status.separateCount &&
      active.every(({ field: id }) => id === shortcuts.id);

    const repeated =
      (onTab && !folded) ||
      (!searchable && !oneLine && period === null && active.length === 0 && status.hint === null);

    const hideWhenEmpty = counted && active.length === 0;
    const details = period !== null || counted;

    const inlineStatus =
      period !== null
        ? "@max-[36rem]/lead:sr-only"
        : details
          ? "@max-[25rem]/lead:sr-only"
          : "max-w-[45%] text-xs text-pretty";

    const result = h.p
      .key("status")
      .attrs({ role: "status", "aria-busy": status.outdated ? "true" : undefined })
      .class(
        "transition-opacity aria-busy:opacity-50 text-sm text-ink-muted tabular-nums",
        repeated || (oneLine && open)
          ? "sr-only"
          : oneLine
            ? "min-w-0 max-md:shrink"
            : inlineStatus,
        hideWhenEmpty && "group-has-[input:placeholder-shown]/lead:sr-only",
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
      );

    const info = details &&
      !repeated &&
      status.text !== null && [
        h.button
          .attrs({
            type: "button",
            "aria-label": period !== null ? "Period details" : "Result count",
            popovertarget: "filter-details",
          })
          .class(
            "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-fill-hover max-md:size-11",
            period !== null ? "@min-[36rem]/lead:hidden" : "@min-[25rem]/lead:hidden",
            hideWhenEmpty && "group-has-[input:placeholder-shown]/lead:hidden",
          )
          .children(Icon(h, Info)),
        h.p
          .attrs({ id: "filter-details", popover: "auto" })
          .class(
            "fixed inset-0 m-auto max-w-[90vw] rounded-lg border border-line bg-surface p-4 text-sm text-ink shadow-lg",
          )
          .children(status.text),
      ];

    const summary = info ? [result, ...info] : result;
    const minimum = "min-w-[min(100%,var(--filter-search-min,9rem))]";

    const toggle =
      fields.length > 0 &&
      h.button
        .key("filters")
        .ref(filterButton)
        .attrs({
          type: "button",
          "aria-label": active.length > 0 ? `Filters, ${active.length} active` : "Filters",
          "aria-expanded": open ? "true" : "false",
          title: "Filters",
          "data-filter-part": "",
        })
        .on("click", Message.ToggledRow())
        .class(toolClass(open || active.length > 0) + " min-w-9 justify-center md:px-2")
        .children(
          Icon(h, ListFilter),
          active.length > 0 && badge(h, active.length, "absolute -end-1.5 -top-1.5"),
        );

    const groups =
      shortcuts !== undefined &&
      h.div
        .key("shortcuts")
        .attr("inert", folded ? "" : undefined)
        .class(
          "relative min-w-0",
          h.props.toolbar ? "flex-1 md:ms-2 max-md:absolute max-md:w-0" : "col-start-1 row-start-1",
          folded && "invisible overflow-hidden",
        )
        .onMount(watchOverflow().pipe(Mount.map((value) => Message.Folded({ folded: value }))))
        .children(shortcutButtons(h, { field: shortcuts, temporary: h.props.temporaryShortcuts }));

    const lead = h.div
      .key("lead")
      .attr("data-filter-part", "")
      .class(
        `group/lead @container/lead relative flex flex-1 items-center gap-1 sm:gap-2 ${searchable ? minimum : "min-w-0"} ${grouped ? "max-md:basis-full" : period === null ? "" : "max-xs:basis-full"}`,
      )
      .children(
        period !== null && periodPicker(h, period, draft),
        searchable &&
          h.div
            .key("search")
            .class(
              "grid min-w-0 flex-1 items-center",
              shortcuts !== undefined &&
                "grid-cols-[minmax(0,1fr)_min(100%,10.5rem)] @min-[58rem]/lead:grid-cols-[minmax(0,1fr)_14.5rem]",
            )
            .children(
              groups,
              h.div
                .key("input")
                .class(
                  "row-start-1 flex min-w-0 items-center gap-1 sm:gap-2",
                  shortcuts !== undefined && !folded ? "col-start-2 ms-2" : "col-span-full",
                )
                .children(
                  h.div.class("min-w-0 flex-1 md:max-w-104").children(h.slots.search),
                  onTab && summary,
                ),
            ),
        !onTab && summary,
      );

    const tools = h.div
      .key("tools")
      .class("flex items-center gap-2 max-xs:flex-wrap" + (grouped ? " max-md:w-full" : ""))
      .children(
        h.slots.grouping,
        h.div
          .key("buttons")
          .class("flex items-center gap-2 max-xs:flex-wrap")
          .children(toggle, h.slots.actions),
      );

    const row = h.div
      .key("line")
      .attr("data-filter-part", "")
      .class(
        "relative flex min-w-0 flex-1 items-center gap-2 max-md:gap-1 max-xs:basis-full",
        draft === null ? "md:h-9 max-md:min-h-11 max-xs:min-h-15" : "flex-wrap",
        listed && "max-xs:flex-wrap",
        h.props.navigation && "@max-[22rem]/filters:col-span-full min-[80rem]:col-span-full",
        h.props.navigation && (open || active.length > 0) && "max-sm:col-span-full",
      )
      .children(
        oneLine && result,
        line,
        draft !== null &&
          dateRangeForm(h, {
            draft,
            bounds: datesField(h.props, draft.field)?.bounds ?? null,
            refused,
          }),
      );

    const root = h.div.attr("data-filter-bar", "");

    const expandedRow = (active.length > 0 || open || draft !== null) && row;

    const layout = h.props.navigation
      ? "@container/filters grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 max-md:[&_nav]:my-1"
      : "space-y-2";

    const bar = h.props.toolbar
      ? root
          .class("space-y-2")
          .children(
            h.div
              .class("page-toolbar flex min-w-0 flex-wrap items-center gap-2 max-[22rem]:gap-1")
              .children(
                h.div
                  .attr("data-filter-part", "")
                  .class(
                    "group/lead @container/lead relative flex min-w-24 flex-1 items-center gap-2",
                  )
                  .children(toggle, h.slots.search, groups, h.slots.grouping, summary),
                h.div
                  .class("ms-auto flex flex-wrap items-center gap-2 max-[22rem]:gap-1")
                  .children(h.slots.actions),
              ),
            expandedRow,
          )
      : oneLine
        ? root.class("flex items-center gap-2 max-xs:flex-wrap").children(tools, row)
        : root.class(layout).children(
            h.props.navigation &&
              h.div
                .key("navigation")
                .class("row-start-2 min-[80rem]:row-start-1 max-sm:self-start")
                .children(h.slots.navigation),
            h.div
              .key("toolbar")
              .class(
                "flex min-w-0 flex-wrap items-center gap-2",
                h.props.navigation &&
                  "col-span-full row-start-1 min-[80rem]:col-span-1 min-[80rem]:col-start-2",
              )
              .children(lead, tools),
            expandedRow,
          );

    return open || draft !== null ? bar.attr(escapeRegion, "").onMount(EscapeRow({})) : bar;
  },
});

export function FilterBar<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly shown: boolean;
    readonly status: typeof Status.Type;
    readonly filters: ReadonlyArray<PageFilter<M> | false>;
    readonly toolbar?: boolean;
    readonly temporaryShortcuts?: boolean;
    readonly period?: PageFilter<M, DatesField>;
    readonly search: View.Content<M, R> | null;
    readonly grouping?: View.Children<M, R>;
    readonly navigation?: View.Content<M, R>;
    readonly actions: View.Children<M, R> | null;
    readonly onClear: M;
    readonly onOpened?: (field: FieldId | null) => M;
  },
) {
  const { key, shown, status, period, search, grouping, actions, onClear, onOpened } = options;

  const filters = options.filters
    .filter((filter) => filter !== false)
    .filter(
      ({ field }) =>
        field.kind !== "choices" ||
        field.finder ||
        field.options.length > 0 ||
        field.chosen.length > 0 ||
        field.problem !== null,
    );

  return Bar(h, {
    key,
    props: {
      shown,
      searchable: search !== null,
      toolbar: options.toolbar ?? false,
      temporaryShortcuts: options.temporaryShortcuts ?? false,
      oneLine: search === null && actions === null,
      grouped: grouping !== undefined,
      navigation: options.navigation !== undefined,
      status,
      fields: filters.map(({ field }) => field),
      period: period?.field ?? null,
    },
    slots: {
      search,
      navigation: options.navigation ?? [],
      grouping: grouping ?? [],
      actions: actions ?? [],
    },
    onEmit: {
      Changed: ({ field, change }) =>
        [...filters, ...(period ? [period] : [])]
          .find((filter) => filter.field.id === field)
          ?.onChange(change),
      Cleared: () => onClear,
      Opened: ({ field }) => onOpened?.(field),
    },
  });
}
