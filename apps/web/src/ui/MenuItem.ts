import { Button } from "effect/ui/kit";

import { Icon } from "./Icon.ts";
import { menuItemClass } from "./Menu.ts";

import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { MenuAction, MenuLink } from "./ContextMenu.ts";

export const moreButtonClass =
  "-me-2 grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink";

function itemButton<M>(
  h: Html.H<M>,
  onPick: M | (() => M),
  { disabled, busy }: { readonly disabled: boolean; readonly busy: boolean },
) {
  const button =
    busy && !disabled
      ? Button(h, { props: { disabled: true, focusableWhenDisabled: true } })
      : Button(h, { props: { disabled } }).on("click", onPick);

  return button.class(`${menuItemClass} disabled:cursor-not-allowed disabled:opacity-60`);
}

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
  return itemButton(h, action, { disabled, busy })
    .attr("aria-pressed", pressed === undefined ? undefined : pressed ? "true" : "false")
    .children(
      Icon(
        h,
        icon,
        pressed === undefined ? "text-ink-muted" : pressed ? "text-accent" : "invisible",
      ),
      h.span.class("truncate").children(label),
    );
}

const entryContent = <M>(
  h: Html.H<M>,
  { icon, label }: Pick<MenuAction<M>, "icon" | "label">,
  progress?: string | null,
) => [
  h.span.class("text-ink-muted").children(icon),
  h.span.class("truncate").children(progress ?? label),
];

export function actionButton<M>(
  h: Html.H<M>,
  entry: MenuAction<M>,
  { busy = false, progress }: { busy?: boolean; progress?: string | null } = {},
) {
  return itemButton(h, entry.onPick, { disabled: entry.disabled ?? false, busy })
    .class(entry.destructive && "text-danger!")
    .children(entryContent(h, entry, progress));
}

export function menuButton<M>(h: Html.H<M>, entry: MenuAction<M> | MenuLink<M>, onFollow: M) {
  return entry.kind === "link"
    ? h.a
        .key(entry.label)
        .attr("href", entry.href)
        .on("click", onFollow)
        .class(menuItemClass)
        .children(entryContent(h, entry))
    : actionButton(h, entry).key(entry.label);
}
