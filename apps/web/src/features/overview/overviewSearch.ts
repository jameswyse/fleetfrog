import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Search } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";

import { toolClass } from "./overviewMenus.ts";
import { revealSearch } from "./revealSearch.ts";

import type { Renderer, View } from "effect/ui";

export interface OverviewSearch<M> {
  readonly inputRef: Renderer.Ref<HTMLInputElement>;
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly maxLength?: number;
  readonly shortcut?: boolean;
  readonly onSearch: (search: string) => M;
  readonly onClear: M;
  readonly field?: View.Part<"input", []>;
  readonly clear?: View.Part<"button", []>;
  readonly onEscape?: M;
}

export const overviewSearch = <M>(h: Html.H<M>, options: OverviewSearch<M>) =>
  SearchBox(h, {
    inputRef: options.inputRef,
    label: options.label,
    placeholder: options.placeholder ?? "Search",
    value: options.value,
    maxLength: options.maxLength,
    shortcut: options.shortcut,
    className:
      "text-sm max-md:h-11 @max-[14rem]/lead:[&>svg]:hidden @max-[14rem]/lead:[&_input]:ps-2",
    onSearch: options.onSearch,
    onClear: options.onClear,
    field: options.field,
    clear: options.clear,
    onEscape: options.onEscape,
  }).onMount(revealSearch({}));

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

const focus = HtmlCommand.focus(fieldRef, () => Component.noop);

const SearchControl = Html.component({
  name: "ToolbarSearch",
  props: Schema.Struct({ shown: Schema.Boolean, filled: Schema.Boolean }),
  model: Schema.Literals(["idle", "editing", "pressed", "leaving"]),
  message: Message,
}).make({
  init: () => "idle",
  update: {
    Opened: ($) =>
      $.set("editing").run(
        focus,
        HtmlCommand.select(fieldRef, () => Component.noop),
      ),
    Focused: () => "editing",
    Pressed: () => "pressed",
    Blurred: ($) => ($.model === "pressed" ? "leaving" : "idle"),
    Released: ($) => ($.model === "leaving" ? "idle" : "editing"),
    Closed: ($) => $.set("idle").run(HtmlCommand.focus(triggerRef, () => Component.noop)),
    FocusField: ($) => $.set("editing").run(focus),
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

    return {
      expanded,
      root: p.part("div", (b) =>
        b
          .attrs({ tabindex: "-1", "data-editing": editing ? "" : undefined })
          .on("focus", Message.FocusField()),
      ),
      trigger: p.part("button", (b) => b.ref(triggerRef).on("click", Message.Opened())),
      clear: p.part("button", (b) => b.on("click", Message.FocusField())),
      field: p.part("input", (b) =>
        b
          .ref(fieldRef)
          .on("focus", Message.Focused())
          .on("blur", Message.Blurred())
          .on(
            "keydown",
            ({ key, composing }) => {
              if (key !== "Escape" || composing) {
                return undefined;
              }

              return p.props.filled ? Message.FocusField() : Message.Closed();
            },
            { preventDefault: true },
          ),
      ),
    };
  },
});

export function toolbarSearch<M>(
  h: Html.H<M>,
  options: Omit<OverviewSearch<M>, "inputRef" | "field" | "clear" | "onEscape" | "shortcut"> & {
    readonly shown: boolean;
  },
) {
  return SearchControl(h, {
    key: "search",
    props: { shown: options.shown, filled: options.value !== "" },
    view: ({ expanded, root, trigger, field, clear }) =>
      root(h.div.ref(control))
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
          overviewSearch(h, {
            ...options,
            field,
            clear,
            inputRef: fieldRef,
            ...(options.value && { onEscape: options.onClear }),
          }).class(!expanded && "hidden"),
        ),
  });
}
