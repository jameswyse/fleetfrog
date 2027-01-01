import { Html } from "effect/ui/html";
import { Search } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";

import { toolClass } from "./overviewMenus.ts";
import { revealSearch } from "./revealSearch.ts";

import type { Renderer } from "effect/ui";

export interface OverviewSearch<M> {
  readonly inputRef: Renderer.Ref<HTMLInputElement>;
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly maxLength?: number;
  readonly shortcut?: boolean;
  readonly onSearch: (search: string) => M;
  readonly onClear: M;
  readonly onBlur?: M;
  readonly onFocus?: M;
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
    onBlur: options.onBlur,
    onFocus: options.onFocus,
    onEscape: options.onEscape,
  }).onMount(revealSearch({}));

export const searchButton = Html.ref("Open list search", "button");

export function toolbarSearch<M>(
  h: Html.H<M>,
  options: OverviewSearch<M> & {
    focused: boolean;
    onOpen: M;
    onClose: M;
  },
) {
  const expanded = options.focused || options.value !== "";

  return h.div
    .class(
      "min-w-0 shrink-0 motion-safe:transition-[width] motion-safe:duration-150 motion-safe:ease-out",
      expanded ? "w-80 max-w-[65%] max-md:w-full max-md:max-w-none" : "w-9 max-md:w-11",
    )
    .children(
      h.button
        .ref(searchButton)
        .attrs({
          type: "button",
          title: options.label,
          tabindex: expanded ? "-1" : undefined,
          "aria-label": options.label,
          "aria-keyshortcuts": options.shortcut === false ? undefined : "/",
          "aria-expanded": expanded ? "true" : "false",
        })
        .class(
          "search-trigger",
          expanded ? "sr-only" : toolClass(false) + " min-w-9 justify-center md:px-2",
        )
        .on("click", options.onOpen)
        .children(Icon(h, Search)),
      overviewSearch(h, {
        ...options,
        onEscape: options.value ? options.onClear : options.onClose,
      }).class(!expanded && "hidden"),
    );
}
