import { Component, type Renderer } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";

export const openSearch = (search: Renderer.Ref<HTMLInputElement>) =>
  [
    HtmlCommand.focus(search, () => Component.noop),
    HtmlCommand.select(search, () => Component.noop),
    HtmlCommand.scrollIntoView(search, () => Component.noop, { block: "nearest" }),
  ] as const;
