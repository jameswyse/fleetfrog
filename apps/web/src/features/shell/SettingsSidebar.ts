import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  BrushCleaning,
  ChevronDown,
  Cloud,
  CirclePlay,
  DatabaseBackup,
  GitPullRequest,
  ScrollText,
  KeyRound,
  LibraryBig,
  MessagesSquare,
  Plug,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import {
  sidebarLinkClass,
  sidebarSubmenuClass,
  sidebarSubmenuItemClass,
} from "#/ui/SidebarLayout.ts";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";
import { Role } from "@fleetfrog/protocol/domain/user";

import { AuditLogFilters } from "../settings/auditLog/AuditLogFilters.ts";

import type { View } from "effect/ui";
import type { IconNode } from "lucide";

const Message = UiSchema.TaggedEnum({ ToggledList: {}, ClosedList: {} });

const toggle = Html.ref("All settings", "button");

const listId = "settings-list";

export const SettingsSidebar = Html.component({
  name: "SettingsSidebar",
  props: Schema.Struct({
    route: AppRoute,
    fleet: Schema.NullOr(Fleet),
    account: Schema.Union([Role, Schema.Literal("Open")]),
    batches: Schema.Int,
  }),
  model: Schema.Struct({ listed: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ listed: false }),
  onPropsChange: ({ route }, previous) =>
    route._tag === previous.route._tag ? undefined : Message.ClosedList(),
  update: {
    ToggledList: ($) => $.evolve({ listed: !$.model.listed }),
    ClosedList: ($) =>
      $.model.listed
        ? $.evolve({ listed: false }).run(HtmlCommand.focus(toggle, () => Component.noop))
        : $.model,
  },
  view: (h, { listed }) => {
    const { route, fleet, account, batches } = h.props;

    const link = (
      level: "top" | "sub",
      href: string,
      label: string,
      icon: IconNode,
      {
        extra,
        nested = [],
      }: {
        readonly extra?: View.Content<typeof Message.Type> | false;
        readonly nested?: ReadonlyArray<View.Content<typeof Message.Type>>;
      } = {},
    ) =>
      h.li.class(level === "top" ? "" : sidebarSubmenuItemClass).children(
        h.a
          .class(sidebarLinkClass)
          .attrs({
            href,
            "aria-current": AppRoute.printPath(route) === href.split("?")[0] ? "page" : undefined,
          })
          .on("click", Message.ClosedList())
          .children(Icon(h, icon), h.span.class("min-w-0 flex-1 truncate").children(label), extra),
        nested.length > 0 && h.ul.class(sidebarSubmenuClass).children(nested),
      );

    const admin = account !== "user";
    const signedIn = account !== "Open";

    const logged = route._tag === "AuditLog" || route._tag === "Running" ? route.search : {};
    const { batch: _, ...search } = logged;

    const running =
      batches > 0 &&
      h.span
        .class("flex items-center gap-1.5 text-xs text-sync tabular-nums")
        .children(Spinner(h), String(batches), h.span.class("sr-only").children(" in progress"));

    return h.div.children(
      h.nav.attr("aria-label", "Settings").children(
        h.button
          .ref(toggle)
          .attrs({
            type: "button",
            "aria-expanded": listed ? "true" : "false",
            "aria-controls": listId,
          })
          .on("click", Message.ToggledList())
          .class(
            "flex min-h-12 w-full items-center justify-between px-4 text-sm font-medium focus-visible:-outline-offset-2 sm:px-8 md:hidden",
          )
          .children(
            "All settings",
            Icon(h, ChevronDown, "size-4.5 text-ink-muted " + (listed ? "rotate-180" : "")),
          ),
        h.ul
          .attr("id", listId)
          .class("space-y-0.5 px-3 pb-4 md:block md:pt-4 " + (listed ? "" : "hidden"))
          .children(
            admin && link("top", AppRoute.Scanning.href(), "Scanning", RefreshCw),
            admin &&
              signedIn &&
              link("top", AppRoute.SessionSettings.href(), "Sessions", MessagesSquare),
            signedIn && link("top", AppRoute.ClientSettings.href(), "Clients", Plug),
            admin &&
              signedIn &&
              link("top", AppRoute.LibrarySettings.href(), "Library", LibraryBig),
            admin &&
              signedIn &&
              link("top", AppRoute.BackupSettings.href(), "Backups", DatabaseBackup),
            admin &&
              signedIn &&
              link("top", AppRoute.GithubSettings.href(), "GitHub", GitPullRequest),
            admin && signedIn && link("top", AppRoute.BoatSettings.href(), "Boat", Cloud),
            admin && link("top", AppRoute.CleanupSettings.href(), "Cleanup", BrushCleaning),
            admin &&
              signedIn &&
              link("top", AppRoute.Authentication.href(), "Authentication", KeyRound, {
                nested: [
                  link("sub", AppRoute.Users.href(), "Users", Users),
                  link("sub", AppRoute.Oidc.href(), "OpenID Connect", ShieldCheck),
                ],
              }),
            link("top", AppRoute.AuditLog.href({ search }), "Audit log", ScrollText, {
              nested: [
                link("sub", AppRoute.Running.href({ search }), "Running", CirclePlay, {
                  extra: running,
                }),
              ],
            }),
          ),
      ),
      route._tag === "AuditLog" &&
        AuditLogFilters(h, { key: account, props: { route, fleet, admin: account === "admin" } }),
    );
  },
});
