import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ChevronDown, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { isPlainClick, type PointerKeys } from "#/ui/plainClick.ts";
import { plural } from "#/ui/plural.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { Role } from "@fleetfrog/protocol/domain/user";

import { findSettings, isPageOpen, visibleSettings } from "../settings/settingsPages.ts";

const Message = UiSchema.TaggedEnum({
  ToggledList: {},
  ToggledGroup: { name: Schema.String },
  Searched: { query: Schema.String },
  ClearedSearch: {},
  OpenedFirstResult: {},
  ChosePage: {},
  ChangedPage: {},
});

const toggle = Html.ref("All settings", "button");
const search = Html.ref("Find a setting", "input");

const choosePage = (keys: PointerKeys) => (isPlainClick(keys) ? Message.ChosePage() : undefined);

const focusToggle = HtmlCommand.focus(toggle, () => Component.noop);
const focusSearch = HtmlCommand.focus(search, () => Component.noop);

const listId = "settings-list";

const linkClass =
  "flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-ink-muted max-md:min-h-11 max-md:flex-wrap max-md:gap-y-1 pointer-coarse:min-h-11 hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:font-medium aria-[current=page]:text-accent-text";

const labelClass = "min-w-0 flex-1 max-md:basis-20 max-md:wrap-anywhere";

const backupsTag = "BackupSettings" satisfies AppRoute["_tag"];

const backupFailedMark = <M>(h: Html.H<M>) =>
  h.span
    .class("flex shrink-0 items-center gap-1 text-xs font-medium text-danger")
    .children(Icon(h, TriangleAlert, "size-3.5"), "Backup failed");

export const SettingsSidebar = Html.component({
  name: "SettingsSidebar",
  props: Schema.Struct({
    route: AppRoute,
    access: Schema.Union([Role, Schema.Literal("Open")]),
    backupFailed: Schema.Boolean,
  }),
  model: Schema.Struct({
    listed: Schema.Boolean,
    query: Schema.String,
    closedGroups: Schema.Array(Schema.String),
  }),
  message: Message,
}).make({
  init: () => ({ listed: false, query: "", closedGroups: [] }),
  onPropsChange: ({ route }, previous) =>
    route._tag === previous.route._tag ? undefined : Message.ChangedPage(),
  update: {
    ToggledList: ($) => {
      const next = $.evolve({ listed: !$.model.listed, query: "" });

      return $.model.listed ? next.run(focusToggle) : next;
    },
    ToggledGroup: ($, { name }) =>
      $.evolve({
        closedGroups: (closed) =>
          closed.includes(name) ? closed.filter((other) => other !== name) : [...closed, name],
      }),
    Searched: ($, { query }) => $.evolve({ query }),
    ClearedSearch: ($) => $.evolve({ query: "" }).run(focusSearch),
    OpenedFirstResult: ($) => {
      const first = findSettings(visibleSettings($.props.access), $.model.query)[0];

      return first === undefined
        ? $.model
        : $.evolve({ listed: false, query: "" })
            .run($.model.listed ? focusToggle : focusSearch)
            .run(Router.push(AppRoute, first.route).pipe(Command.asNoop));
    },
    ChosePage: ($) => {
      const { listed, query } = $.model;
      const next = $.evolve({ listed: false, query: "" });

      if (listed) {
        return next.run(focusToggle);
      }

      return query === "" ? next : next.run(focusSearch);
    },
    ChangedPage: ($) => {
      const { route, access } = $.props;

      const opened = visibleSettings(access).find(({ pages }) =>
        pages.some((page) => isPageOpen(page, route)),
      );

      return $.evolve({
        listed: false,
        query: "",
        closedGroups: (closed) => closed.filter((name) => name !== opened?.name),
      });
    },
  },
  view: (h, { listed, query, closedGroups }) => {
    const { route, access, backupFailed } = h.props;
    const groups = visibleSettings(access);
    const current = groups.flatMap(({ pages }) => pages).find((page) => isPageOpen(page, route));
    const searching = query.trim() !== "";
    const found = findSettings(groups, query);
    const firstBackupsResult = found.findIndex(({ route: { _tag } }) => _tag === backupsTag);
    const closeList = listed ? Message.ToggledList() : undefined;
    const onEscape = query === "" ? closeList : Message.ClearedSearch();

    const results = h.ul
      .key("results")
      .class(sidebarList.rows)
      .children(
        found.map(({ name, within, icon, route: page }, index) =>
          h.li.key(`${within} › ${name}`).children(
            h.a
              .class(linkClass)
              .attr("href", AppRoute.print(page))
              .on("click", choosePage)
              .children(
                Icon(h, icon),
                h.span
                  .class(labelClass)
                  .children(
                    h.span.class("block text-ink").children(name),
                    h.span.class("block text-xs").children(within),
                  ),
                backupFailed && index === firstBackupsResult && backupFailedMark(h),
              ),
          ),
        ),
      );

    const menu = groups.map(({ name, pages }) => {
      const open = !closedGroups.includes(name);
      const pagesId = `settings-${name.toLowerCase()}`;
      const headingId = `${pagesId}-heading`;

      const hidesFailure =
        !open && backupFailed && pages.some((page) => page.route._tag === backupsTag);

      return h.div.key(name).children(
        h.button
          .attrs({
            id: headingId,
            type: "button",
            "aria-expanded": open ? "true" : "false",
            "aria-controls": open ? pagesId : undefined,
          })
          .on("click", Message.ToggledGroup({ name }))
          .class(
            sidebarList.heading +
              " max-md:min-h-11 max-md:flex-wrap max-md:gap-y-1 pointer-coarse:min-h-11",
          )
          .children(
            h.span.class(labelClass).children(name),
            hidesFailure && backupFailedMark(h),
            Icon(h, ChevronDown, "size-4 " + (open ? "" : "-rotate-90 rtl:rotate-90")),
          ),
        open &&
          h.ul
            .attrs({ id: pagesId, "aria-labelledby": headingId })
            .class(
              "max-md:grid max-md:gap-x-1 max-md:gap-y-0.5 max-md:@min-[18.25rem]:grid-cols-2 md:space-y-0.5",
            )
            .children(
              pages.map((page) =>
                h.li
                  .key(page.name)
                  .class(
                    "only:col-span-full",
                    backupFailed && page.route._tag === backupsTag && "col-span-full",
                  )
                  .children(
                    h.a
                      .class(linkClass)
                      .attrs({
                        href: AppRoute.print(page.route),
                        "aria-current": isPageOpen(page, route) ? "page" : undefined,
                      })
                      .on("click", choosePage)
                      .children(
                        Icon(h, page.icon),
                        h.span.class(labelClass).children(page.name),
                        backupFailed && page.route._tag === backupsTag && backupFailedMark(h),
                      ),
                  ),
              ),
            ),
      );
    });

    return h.nav
      .attr("aria-label", "Settings")
      .on("keydown", ({ key }) => (key === "Escape" ? onEscape : undefined))
      .children(
        h.button
          .ref(toggle)
          .attrs({
            type: "button",
            "aria-expanded": listed ? "true" : "false",
            "aria-controls": listId,
          })
          .on("click", Message.ToggledList())
          .class(
            "flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1 text-sm font-medium focus-visible:-outline-offset-2 sm:px-8 md:hidden",
          )
          .children(
            current &&
              route._tag !== "Users" &&
              h.span
                .attr("aria-hidden", "true")
                .class("me-auto min-w-0 text-base font-semibold wrap-anywhere")
                .children(current.name),
            backupFailed && backupFailedMark(h),
            h.span
              .class("flex min-w-0 items-center gap-2")
              .children(
                "All settings",
                Icon(
                  h,
                  ChevronDown,
                  "size-4.5 shrink-0 text-ink-muted " + (listed ? "rotate-180" : ""),
                ),
              ),
          ),
        h.div
          .attr("id", listId)
          .class(
            "@container space-y-1 px-3 pb-4 md:block md:space-y-3 md:pt-3 " +
              (listed ? "" : "hidden"),
          )
          .children(
            SearchBox(h, {
              inputRef: search,
              label: "Find a setting",
              placeholder: "Find a setting",
              value: query,
              shortcut: false,
              className: "text-sm max-md:h-11",
              onSearch: (text) => Message.Searched({ query: text }),
              onClear: Message.ClearedSearch(),
              onEnter: () => Message.OpenedFirstResult(),
              onEscape,
            }),
            h.p
              .attr("role", "status")
              .class(
                found.length > 0 || !searching
                  ? "sr-only"
                  : "px-2.5 py-2 text-sm wrap-anywhere text-ink-muted",
              )
              .children(
                searching &&
                  (found.length > 0
                    ? plural(found.length, "result")
                    : `No settings match "${query.trim()}".`),
              ),
            searching ? found.length > 0 && results : menu,
          ),
      );
  },
});
