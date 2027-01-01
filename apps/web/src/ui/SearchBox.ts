import { Search, X } from "lucide";

import { Icon } from "./Icon.ts";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function SearchBox<M>(
  h: Html.H<M>,
  options: {
    inputRef: Renderer.Ref<HTMLInputElement>;
    label: string;
    placeholder: string;
    value: string;
    maxLength?: number | undefined;
    shortcut?: boolean | undefined;
    className: string;
    onSearch: (query: string) => M;
    onClear: M;
    field?: View.Part<"input", []> | undefined;
    clear?: View.Part<"button", []> | undefined;
    onEnter?: (pressed: { readonly shift: boolean }) => M | undefined;
    onEscape?: M | undefined;
  },
) {
  const { shortcut = true } = options;

  return h.div.class("relative " + options.className).children(
    Icon(
      h,
      Search,
      "pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-ink-muted max-xs:hidden",
    ),
    (options.field?.(h.input) ?? h.input)
      .ref(options.inputRef)
      .attrs({
        type: "search",
        "aria-label": options.label,
        "aria-keyshortcuts": shortcut ? "/" : undefined,
        placeholder: options.placeholder,
        maxlength: options.maxLength?.toString(),
      })
      .value(options.value)
      .on("input", ({ value }) => options.onSearch(value))
      .on(
        "keydown",
        ({ key, shift, composing }) => {
          if (composing) {
            return undefined;
          }

          if (key === "Escape") {
            return options.onEscape;
          }

          return key === "Enter" ? options.onEnter?.({ shift }) : undefined;
        },
        { preventDefault: true },
      )
      .class(
        "peer h-full min-h-9 max-md:pe-11 w-full rounded-md border border-line bg-surface ps-8 pe-9 max-xs:ps-2 max-sm:placeholder-shown:pe-1 [&::-webkit-search-cancel-button]:hidden",
      ),
    (options.clear?.(h.button) ?? h.button)
      .attrs({ type: "button", "aria-label": "Clear the search" })
      .on("click", options.onClear)
      .on("keydown", ({ key, composing }) =>
        key === "Escape" && !composing ? options.onEscape : undefined,
      )
      .class(
        "absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 max-xs:end-0 pointer-coarse:end-0 pointer-coarse:size-9 max-md:size-11! max-md:end-0! place-items-center rounded text-ink-muted peer-placeholder-shown:hidden hover:bg-surface-raised hover:text-ink",
      )
      .children(Icon(h, X)),
    shortcut &&
      h.kbd
        .attr("aria-hidden", "true")
        .class(
          "pointer-events-none absolute end-2 top-1/2 hidden min-w-5 -translate-y-1/2 rounded border border-line bg-surface-raised px-1 text-center font-mono text-xs leading-5 text-ink-muted sm:peer-[:placeholder-shown:not(:focus)]:block",
        )
        .children("/"),
  );
}
