import { Schema } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";

import { focusNewRows, rowControls } from "#/ui/focusNewRows.ts";
import { plural } from "#/ui/plural.ts";

const limit = 8;
const Expanded = UiSchema.TaggedEnum({ Expanded: {} });

const ExpandableList = Html.component({
  name: "ExpandableList",
  props: Schema.Struct({
    length: Schema.Int,
    total: Schema.Int,
    noun: Schema.String,
    pluralNoun: Schema.String,
    listClassName: Schema.String,
    footerClassName: Schema.String,
    initialExpanded: Schema.Boolean,
    movesFocus: Schema.Boolean,
  }),
  slots: ["first", "rest"],
  model: Schema.Boolean,
  message: Expanded,
  events: Expanded,
}).make({
  init: ({ props }) => props.initialExpanded,
  update: ($, event) => $.set(true).emit(event),
  view: (h, expanded) => {
    const { length, total, noun, pluralNoun, listClassName, footerClassName, movesFocus } = h.props;
    const more = (count: number) => plural(count, `more ${noun}`, `more ${pluralNoun}`);

    return h.div.class("contents").children(
      h.ul.class(listClassName).children(h.slots.first, expanded && h.slots.rest),
      !expanded && length > limit
        ? (movesFocus ? h.button.onMount(focusNewRows({ rows: rowControls })) : h.button)
            .attr("type", "button")
            .on("click", Expanded.Expanded())
            .class(
              `mt-2 text-sm max-md:min-h-11 text-accent-text underline-offset-2 hover:underline ${footerClassName}`,
            )
            .children(`Show ${more(length - limit)}`)
        : total > length &&
            h.p
              .class(`mt-2 text-xs text-ink-muted ${footerClassName}`)
              .children(`${more(total - length)} not listed`),
    );
  },
});

export function ShortList<M, Item>(
  h: Html.H<M>,
  {
    key,
    items,
    total,
    noun,
    pluralNoun = `${noun}s`,
    render,
    listClassName = "space-y-1",
    footerClassName = "",
    initialExpanded = false,
    movesFocus = false,
    onExpand,
  }: {
    readonly key: string;
    readonly items: ReadonlyArray<Item>;
    readonly total: number;
    readonly noun: string;
    readonly pluralNoun?: string;
    readonly render: (item: Item) => View.Content<M>;
    readonly listClassName?: string;
    readonly footerClassName?: string;
    readonly initialExpanded?: boolean;
    readonly movesFocus?: boolean;
    readonly onExpand?: M;
  },
) {
  return ExpandableList(h, {
    key,
    props: {
      length: items.length,
      total,
      noun,
      pluralNoun,
      listClassName,
      footerClassName,
      initialExpanded,
      movesFocus,
    },
    ...(onExpand !== undefined && { onEmit: () => onExpand }),
    slots: { first: items.slice(0, limit).map(render), rest: items.slice(limit).map(render) },
  });
}
