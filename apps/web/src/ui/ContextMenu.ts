import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ContextMenu as KitContextMenu, Menu as KitMenu } from "effect/ui/kit";
import { Check, ChevronRight, ExternalLink } from "lucide";

import { Icon } from "./Icon.ts";
import { keepTextMenu } from "./keepTextMenu.ts";
import { menuItemClass } from "./Menu.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const OpenContextMenu = Schema.Struct({
  target: Schema.String,
  submenu: Schema.NullOr(Schema.String),
  opening: Schema.NullOr(Schema.String),
});
export type OpenContextMenu = typeof OpenContextMenu.Type;

export const ContextMenuChange = UiSchema.TaggedEnum({
  Opened: { target: Schema.String },
  Closed: {},
  OpenedSubmenu: { label: Schema.String },
  ClosedSubmenu: {},
  PickedDialog: { label: Schema.String },
});
export type ContextMenuChange = typeof ContextMenuChange.Type;

export const changedMenu = (change: ContextMenuChange) => (open: OpenContextMenu | null) =>
  ContextMenuChange.match(change, {
    Opened: ({ target }): OpenContextMenu | null => ({
      target,
      submenu: null,
      opening: null,
    }),
    Closed: () => (open?.opening ? open : null),
    OpenedSubmenu: ({ label }) => open && { ...open, submenu: label },
    ClosedSubmenu: () => open && { ...open, submenu: null },
    PickedDialog: ({ label }) => open && { ...open, opening: label },
  });

interface Labelled<M> {
  readonly label: string;
  readonly icon: View.Content<M> | null;
}

export interface MenuAction<M> extends Labelled<M> {
  readonly kind: "action";
  readonly onPick: M;
  readonly opensDialog?: boolean;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
}

export interface MenuLink<M> extends Labelled<M> {
  readonly kind: "link";
  readonly href: string;
  readonly newTab?: boolean;
  readonly external?: boolean;
  readonly download?: boolean;
}

export interface MenuChoices<M> extends Labelled<M> {
  readonly kind: "choices";
  readonly choices: ReadonlyArray<
    Labelled<M> & { readonly value: string; readonly chosen: boolean; readonly onPick: M }
  >;
}

export type MenuEntry<M> = MenuAction<M> | MenuLink<M> | MenuChoices<M>;
export type MenuSections<M> = ReadonlyArray<ReadonlyArray<MenuEntry<M>>>;

export const openInNewTab = <M>(h: Html.H<M>, href: string): MenuLink<M> => ({
  kind: "link",
  label: "Open in new tab",
  icon: Icon(h, ExternalLink),
  href,
  newTab: true,
});

const itemClass =
  menuItemClass +
  " max-md:min-h-11 cursor-default select-none -outline-offset-2 data-highlighted:bg-surface-raised data-popup-open:bg-surface-raised";

const popupClass =
  "max-h-(--available-height) w-max max-w-[min(20rem,var(--available-width,100vw))] min-w-[min(13rem,var(--available-width,100vw))] overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface p-1 text-sm text-ink shadow-xl outline-none";

const positionerClass =
  "w-max max-w-none max-h-none overflow-visible border-0 bg-transparent p-0 text-inherit";

export type MenuArea<M> = (target: string) => ReturnType<Html.H<M>["div"]["attr"]>;

export function ContextMenu<M, R>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly open: OpenContextMenu | null;
    readonly sections: MenuSections<M>;
    readonly disabled?: boolean;
    readonly onChange: (change: ContextMenuChange) => M;
    readonly view: (area: MenuArea<M>) => View.Content<M, R>;
  },
) {
  const { key, label, open, sections, disabled = false, onChange } = options;
  const prefix = `${key}-menu-`;
  const entries = sections.flat();

  const content = (entry: Labelled<M>) => [
    h.span
      .class(
        "grid size-4 shrink-0 place-items-center text-ink-muted group-data-destructive:text-danger",
      )
      .children(entry.icon),
    h.span.class("min-w-0 truncate").children(entry.label),
  ];

  const submenu = (
    entry: MenuChoices<M>,
    item: (trigger: ReturnType<typeof h.div.class>) => View.Content<M>,
  ): View.Content<M> =>
    KitMenu(h, {
      key: entry.label,
      props: {
        open: open?.submenu === entry.label,
        parentItem: entry.label,
        items: entry.choices.map((choice) => ({
          value: choice.value,
          label: choice.label,
          checked: choice.chosen,
        })),
      },
      onEmit: {
        RequestedOpen: () => onChange(ContextMenuChange.OpenedSubmenu({ label: entry.label })),
        RequestedClose: () => onChange(ContextMenuChange.ClosedSubmenu()),
        Picked: ({ value }) => entry.choices.find((choice) => choice.value === value)?.onPick,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (menu) =>
        h.div.class("contents").children(
          item(menu.submenuTrigger(h.div)),
          menu.positioner(h.div.class(positionerClass)).children(
            menu.popup(h.div.class(popupClass)).children(
              entry.choices.map((choice) =>
                menu
                  .radioItem({
                    element: h.div.key(choice.value).class(itemClass),
                    value: choice.value,
                    closeOnClick: true,
                  })
                  .children(
                    content(choice),
                    choice.chosen && Icon(h, Check, "ms-auto text-accent-text"),
                  ),
              ),
            ),
          ),
        ),
    });

  return KitContextMenu(h, {
    key,
    props: {
      open: open !== null && open.opening === null,
      disabled,
      items: entries.map((entry) => ({
        value: entry.label,
        label: entry.label,
        disabled: entry.kind === "action" && entry.disabled === true,
      })),
    },
    onEmit: {
      RequestedOpen: ({ triggerId }) =>
        triggerId === null
          ? undefined
          : onChange(ContextMenuChange.Opened({ target: triggerId.slice(prefix.length) })),
      RequestedClose: () => onChange(ContextMenuChange.Closed()),
      Picked: ({ value }) => {
        const picked = entries.find((entry) => entry.label === value);

        if (picked?.kind !== "action") {
          return undefined;
        }

        return picked.opensDialog
          ? onChange(ContextMenuChange.PickedDialog({ label: picked.label }))
          : picked.onPick;
      },
      Highlighted: () => undefined,
      Settled: (settled) => {
        const opening = entries.find((entry) => entry.label === open?.opening);

        return !settled.open && opening?.kind === "action" ? opening.onPick : undefined;
      },
    },
    view: (menu) =>
      h.div
        .class("contents")
        .onMount(keepTextMenu())
        .children(
          options.view((target) =>
            menu.trigger(h.div.attrs({ id: prefix + target, tabindex: "-1" })),
          ),
          menu.positioner(h.div.class(positionerClass)).children(
            menu.popup(h.div.attr("aria-label", label).class(popupClass)).children(
              sections
                .filter((section) => section.length > 0)
                .flatMap((section, index) => [
                  index > 0 &&
                    menu.separator(h.div.key(`divider-${index}`).class("my-1 h-px bg-line")),
                  ...section.map((entry) => {
                    switch (entry.kind) {
                      case "action":
                        return menu
                          .item({
                            element: h.div
                              .key(entry.label)
                              .attr("data-destructive", entry.destructive ? "" : undefined)
                              .class(itemClass + " group data-destructive:text-danger"),
                            value: entry.label,
                          })
                          .children(content(entry));

                      case "link":
                        return menu
                          .linkItem({
                            element: h.a
                              .key(entry.label)
                              .attrs({
                                href: entry.href,
                                ...(entry.newTab && {
                                  target: "_blank",
                                  rel: "noopener noreferrer",
                                }),
                                ...((entry.external || entry.download) && { rel: "external" }),
                                ...(entry.download && { download: "" }),
                              })
                              .class(itemClass),
                            value: entry.label,
                            closeOnClick: true,
                          })
                          .children(content(entry));

                      case "choices":
                        return submenu(entry, (trigger) =>
                          menu
                            .item({ element: trigger.class(itemClass), value: entry.label })
                            .children(
                              content(entry),
                              Icon(h, ChevronRight, "ms-auto text-ink-muted rtl:-scale-x-100"),
                            ),
                        );

                      default: {
                        const _exhaustive: never = entry;

                        return _exhaustive;
                      }
                    }
                  }),
                ]),
            ),
          ),
        ),
  });
}
