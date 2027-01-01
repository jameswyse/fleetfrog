import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft, ChevronDown } from "lucide";

import { backToList } from "#/ui/backToList.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { sidebarList } from "#/ui/sidebarList.ts";

import { draggedClass, draggedHeading, dropGroup, isDraggedHeading } from "../groups/groupDrag.ts";
import { groupIcon } from "../groups/groupIcon.ts";
import { memberWords, type MemberKind } from "../groups/groupMembers.ts";
import { ungrouped } from "./overviewSections.ts";

import type { Renderer, View } from "effect/ui";

import type { MenuArea } from "#/ui/ContextMenu.ts";

import type { Group } from "../groups/groupCommands.ts";
import type { GroupDrag } from "../groups/groupDrag.ts";

export const revealCurrent = Mount.make(
  "RevealCurrent",
  {
    args: {
      current: Schema.NullOr(Schema.String),
      loaded: Schema.Boolean,
      listed: Schema.Boolean,
      searching: Schema.Boolean,
      detailed: Schema.optionalKey(Schema.Boolean),
    },
  },
  (list: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.filter(({ searching }) => !searching),
      Stream.runForEach(() =>
        Effect.sync(() => {
          const row = list.querySelector("[aria-current]")?.getBoundingClientRect();
          const area = list.getBoundingClientRect();

          if (row && (row.top < area.top || row.bottom > area.bottom)) {
            list.scrollTop += row.top - area.top - (area.height - row.height) / 2;
          }
        }),
      ),
      Effect.as(Component.noop),
    ),
);

export const sidebarToggle = Html.ref("Toggle list", "button");

const toolClass =
  "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink";

export function OverviewSidebar<M, R>(
  h: Html.H<M>,
  options: {
    readonly kind: MemberKind;
    readonly overviewUrl: string;
    readonly current: string | null;
    readonly loaded: boolean;
    readonly listed: boolean;
    readonly picker?: boolean;
    readonly search: string;
    readonly shortcut?: boolean;
    readonly searchRef: Renderer.Ref<HTMLInputElement>;
    readonly onSearch: (search: string) => M;
    readonly onClearSearch: M;
    readonly onToggleList: M;
    readonly sections: ReadonlyArray<View.Content<M, R>>;
  },
) {
  const { kind, overviewUrl, current, loaded, listed, search, searchRef, sections } = options;
  const { picker = false } = options;
  const collapsed = picker && !listed;

  const tool = picker
    ? "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 font-medium wrap-anywhere hover:bg-surface-raised"
    : toolClass + " max-md:size-[44px]";

  const words = memberWords[kind];
  const searching = search.trim() !== "";

  const toggle = h.button
    .ref(sidebarToggle)
    .attrs({
      type: "button",
      "aria-label": words.list,
      "aria-expanded": listed ? "true" : "false",
    })
    .on("click", options.onToggleList)
    .class(tool + " md:hidden")
    .children(
      picker && words.list,
      Icon(h, ChevronDown, "size-4.5 " + (listed ? "rotate-180" : "")),
    );

  return h.nav
    .attr("aria-label", words.title)
    .class(clearsAppHeader, "max-md:[&_input]:min-h-11", kind === "machine" && "machine-page")
    .children(
      h.div
        .class(picker ? "flex flex-wrap items-center justify-between px-2" : sidebarList.toolbar)
        .children(
          h.a
            .attrs({ href: overviewUrl, "aria-label": words.all, title: words.all })
            .class(tool)
            .onMount(backToList())
            .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100"), picker && words.all),
          picker && toggle,
          !collapsed &&
            SearchBox(h, {
              inputRef: searchRef,
              shortcut: options.shortcut ?? true,
              label: words.search,
              placeholder: "Search",
              value: search,
              className: picker ? "basis-full min-w-0 my-2 mx-2" : "min-w-0 flex-1",
              onSearch: options.onSearch,
              onClear: options.onClearSearch,
            }),
          !picker && toggle,
        ),
      !collapsed &&
        h.div
          .class(
            "relative max-h-[min(18rem,50dvh)] md:max-h-[calc(100dvh-var(--app-header-height)-3.25rem)] " +
              sidebarList.scroller +
              " " +
              (listed ? "" : "max-md:hidden"),
          )
          .onMount(revealCurrent({ current, loaded, listed, searching }))
          .children(
            h.p
              .attr("role", "status")
              .class("px-4 py-6 text-center text-ink-muted empty:sr-only empty:p-0")
              .children(searching && sections.length === 0 && words.noMatch),
            h.div.class(sidebarList.sections).children(sections),
          ),
    );
}

export const revealGroup =
  (groupId: string | null) => (folded: Readonly<Record<string, boolean>>) => ({
    ...folded,
    [groupId ?? ungrouped]: false,
  });

export function SidebarGroup<M, R>(
  h: Html.H<M>,
  options: {
    readonly kind: MemberKind;
    readonly group: Group | null;
    readonly count: number | null;
    readonly folded: boolean;
    readonly searching: boolean;
    readonly drag: GroupDrag | null;
    readonly area: MenuArea<M>;
    readonly foldedNote?: View.Content<M> | false;
    readonly rows: ReadonlyArray<View.Content<M, R>>;
    readonly onToggle: M;
  },
) {
  const { kind, group, count, folded, searching, drag, area, foldedNote, rows, onToggle } = options;
  const id = group?.id ?? ungrouped;
  const listId = "sidebar-group-" + id;
  const open = searching || !folded;

  const heading = h.button
    .attrs({
      ...(group && draggedHeading(group.id)),
      type: "button",
      "aria-disabled": searching ? "true" : undefined,
      "aria-expanded": open ? "true" : "false",
      "aria-controls": open ? listId : undefined,
    })
    .on("click", () => (searching ? undefined : onToggle))
    .class(
      sidebarList.heading,
      kind === "project" && "max-md:min-h-11",
      group && isDraggedHeading(group.id, drag) && draggedClass,
    )
    .children(
      groupIcon(h, group ?? { id, icon: null }, "size-4"),
      h.span
        .class("shared-element min-w-0 truncate")
        .onMount(sharedElement({ name: `${kind}s-${group?.id ?? "other"}` }))
        .children(group?.name ?? memberWords[kind].others),
      !open && foldedNote,
      count !== null && h.span.class(sidebarList.headingCount).children(String(count)),
      !searching && Icon(h, ChevronDown, open ? "" : "-rotate-90 rtl:rotate-90"),
    );

  return h.div
    .key(id)
    .attrs({ ...dropGroup(id, drag), "data-color": group?.color ?? "none" })
    .class(group ? sidebarList.group : sidebarList.ungrouped)
    .children(
      group === null ? heading : area(id).children(heading),
      open && h.ul.key("rows").attr("id", listId).class(sidebarList.rows).children(rows),
    );
}
