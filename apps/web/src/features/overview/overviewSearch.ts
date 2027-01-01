import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Search } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";

import { toolClass } from "./overviewMenus.ts";
import { revealSearch } from "./revealSearch.ts";

export interface OverviewSearch<M> {
  readonly shown: boolean;
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly maxLength?: number;
  readonly onSearch: (search: string) => M;
  readonly onClear: M;
}

const control = Html.ref("List search", "div");
const fieldRef = Html.ref("Search field", "input");
const triggerRef = Html.ref("Open list search", "button");

export const focusToolbarSearch = HtmlCommand.focus(control, () => Component.noop);

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Focused: {},
  Blurred: {},
  Closed: {},
  FocusField: {},
  Pressed: {},
  Released: {},
});

const focus = HtmlCommand.focus(fieldRef, () => Message.Focused());

export const SearchControl = Html.component({
  name: "ToolbarSearch",
  props: Schema.Struct({ shown: Schema.Boolean, filled: Schema.Boolean }),
  model: Schema.Literals(["idle", "focusing", "editing", "pressed", "leaving"]),
  message: Message,
}).make({
  init: () => "idle",
  update: {
    Opened: ($) =>
      $.set("focusing").run(
        focus,
        HtmlCommand.select(fieldRef, () => Component.noop),
      ),
    Focused: () => "editing",
    Pressed: () => "pressed",
    Blurred: ($) => ($.model === "pressed" ? "leaving" : "idle"),
    Released: ($) => ($.model === "leaving" ? "idle" : "editing"),
    Closed: ($) => $.set("idle").run(HtmlCommand.focus(triggerRef, () => Component.noop)),
    FocusField: ($) => $.set("focusing").run(focus),
  },
  subscriptions: ({ props, model }) => [
    props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.Opened() }]),
    model === "editing" &&
      HtmlSubscription.onDocument("mousedown", Message.Pressed(), { capture: true }),
    ...(model === "pressed" || model === "leaving"
      ? [
          HtmlSubscription.onDocument("mouseup", Message.Released(), { capture: true }),
          HtmlSubscription.onDocument("pointercancel", Message.Released(), { capture: true }),
          HtmlSubscription.onWindow("blur", Message.Released()),
        ]
      : []),
  ],
  parts: (p, model) => {
    const editing = model !== "idle";
    const expanded = editing || p.props.filled;

    const escape = ({ key, composing }: { key: string; composing: boolean }) => {
      if (key !== "Escape" || composing || !expanded) {
        return undefined;
      }

      return p.props.filled ? Message.FocusField() : Message.Closed();
    };

    return {
      expanded,
      inputRef: fieldRef,
      done: p.part("button", (b) =>
        b
          .on("mousedown", Message.Pressed(), { preventDefault: true })
          .on("click", Message.Closed())
          .on("keydown", escape, { preventDefault: true }),
      ),
      match: p.part("button", (b) => b.on("keydown", escape, { preventDefault: true })),
      root: p.part("div", (b) =>
        b
          .attr("data-editing", editing ? "" : undefined)
          .on("focus", Message.FocusField())
          .on("focusout", ({ within }) =>
            within || model === "focusing" ? undefined : Message.Blurred(),
          ),
      ),
      trigger: p.part("button", (b) => b.ref(triggerRef).on("click", Message.Opened())),
      clear: p.part("button", (b) =>
        b.on("click", Message.FocusField()).on("keydown", escape, { preventDefault: true }),
      ),
      field: p.part("input", (b) =>
        b
          .ref(fieldRef)
          .on("focus", Message.Focused())
          .on("keydown", escape, { preventDefault: true }),
      ),
    };
  },
});

export function toolbarSearch<M>(h: Html.H<M>, options: OverviewSearch<M>) {
  return SearchControl(h, {
    key: "search",
    props: { shown: options.shown, filled: options.value !== "" },
    view: ({ expanded, root, trigger, field, clear }) =>
      root(h.div.ref(control).attr("tabindex", "-1"))
        .class(
          "toolbar-search min-w-0 shrink-0 motion-safe:transition-[width] motion-safe:duration-150 motion-safe:ease-out",
          expanded ? "w-80 max-w-[65%] max-md:flex-1 max-md:max-w-none" : "w-9 max-md:w-11",
        )
        .children(
          trigger(h.button)
            .attrs({
              type: "button",
              title: options.label,
              tabindex: expanded ? "-1" : undefined,
              "aria-label": options.label,
              "aria-keyshortcuts": "/",
              "aria-expanded": expanded ? "true" : "false",
            })
            .class(expanded ? "sr-only" : toolClass(false) + " min-w-9 justify-center md:px-2")
            .children(Icon(h, Search)),
          SearchBox(h, {
            ...options,
            placeholder: options.placeholder ?? "Search",
            className:
              "text-sm max-md:h-11 @max-[14rem]/lead:[&>svg]:hidden @max-[14rem]/lead:[&_input]:ps-2",
            field,
            clear,
            inputRef: fieldRef,
            ...(options.value && { onEscape: options.onClear }),
          })
            .class(!expanded && "hidden")
            .onMount(revealSearch({})),
        ),
  });
}
