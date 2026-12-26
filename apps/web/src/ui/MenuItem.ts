import { Button } from "effect/ui/kit";

import { Icon } from "./Icon.ts";
import { menuItemClass } from "./Menu.ts";

import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { MenuAction, MenuLink } from "./ContextMenu.ts";

export const moreButtonClass =
  "-me-2 grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink";

export function MenuItem<M>(
  h: Html.H<M>,
  icon: IconNode,
  label: string,
  action: M | (() => M),
  {
    disabled = false,
    busy = false,
    pressed,
  }: { disabled?: boolean; busy?: boolean; pressed?: boolean } = {},
) {
  const button =
    busy && !disabled
      ? Button(h, { props: { disabled: true, focusableWhenDisabled: true } })
      : Button(h, { props: { disabled } }).on("click", action);

  return button
    .attr("aria-pressed", pressed === undefined ? undefined : pressed ? "true" : "false")
    .class(`${menuItemClass} disabled:cursor-not-allowed disabled:opacity-60`)
    .children(
      Icon(
        h,
        icon,
        pressed === undefined ? "text-ink-muted" : pressed ? "text-accent" : "invisible",
      ),
      h.span.class("truncate").children(label),
    );
}

export function menuButton<M>(h: Html.H<M>, entry: MenuAction<M> | MenuLink<M>, onFollow: M) {
  const content = [
    h.span.class("text-ink-muted").children(entry.icon),
    h.span.class("truncate").children(entry.label),
  ];

  return entry.kind === "link"
    ? h.a
        .key(entry.label)
        .attr("href", entry.href)
        .on("click", onFollow)
        .class(menuItemClass)
        .children(content)
    : h.button
        .key(entry.label)
        .attr("type", "button")
        .on("click", entry.onPick)
        .class(menuItemClass, entry.destructive && "text-danger!")
        .children(content);
}
