import { SearchBox } from "#/ui/SearchBox.ts";

import { revealSearch } from "./revealSearch.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

export interface OverviewSearch<M> {
  readonly inputRef: Renderer.Ref<HTMLInputElement>;
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly maxLength?: number;
  readonly shortcut?: boolean;
  readonly onSearch: (search: string) => M;
  readonly onClear: M;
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
  }).onMount(revealSearch({}));
