import {
  BrushCleaning,
  CirclePlay,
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

import { AuditLogFilters } from "../settings/auditLog/AuditLogFilters.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { Role } from "@fleetfrog/protocol/domain/user";

export function sidebar<M>(
  h: Html.H<M>,
  route: AppRoute,
  { fleet, account }: { readonly fleet: Fleet | null; readonly account: Role | "Open" },
  batches: number,
) {
  const link = (
    level: "top" | "sub",
    href: string,
    label: string,
    icon: View.Content<M>,
    extra?: View.Children<M, never>,
    nested?: View.Children<M, never>,
  ) =>
    h.li.class(level === "top" ? "" : sidebarSubmenuItemClass).children(
      h.a
        .class(sidebarLinkClass)
        .attrs({
          href,
          "aria-current": AppRoute.printPath(route) === href.split("?")[0] ? "page" : undefined,
        })
        .children(icon, h.span.class("min-w-0 flex-1 truncate").children(label), extra ?? []),
      nested && nested.length > 0 && h.ul.class(sidebarSubmenuClass).children(nested),
    );

  const nav = (label: string, ...links: View.Children<M, never>) =>
    h.nav
      .attr("aria-label", label)
      .class("px-3 py-4")
      .children(h.ul.class("space-y-0.5").children(links));

  const admin = account !== "user";

  const logged = route._tag === "AuditLog" || route._tag === "Running" ? route.search : {};
  const { batch: _, ...search } = logged;

  const settings = nav(
    "Settings",
    admin && link("top", AppRoute.Scanning.href(), "Scanning", Icon(h, RefreshCw)),
    account !== "Open" &&
      link("top", AppRoute.SessionSettings.href(), "Sessions", Icon(h, MessagesSquare)),
    account !== "Open" && link("top", AppRoute.ClientSettings.href(), "Clients", Icon(h, Plug)),
    admin &&
      account !== "Open" &&
      link("top", AppRoute.LibrarySettings.href(), "Library", Icon(h, LibraryBig)),
    admin && link("top", AppRoute.CleanupSettings.href(), "Cleanup", Icon(h, BrushCleaning)),
    admin &&
      account !== "Open" &&
      link(
        "top",
        AppRoute.Authentication.href(),
        "Authentication",
        Icon(h, KeyRound),
        [],
        [
          link("sub", AppRoute.Users.href(), "Users", Icon(h, Users)),
          link("sub", AppRoute.Oidc.href(), "OpenID Connect", Icon(h, ShieldCheck)),
        ],
      ),
    link(
      "top",
      AppRoute.AuditLog.href({ search }),
      "Audit log",
      Icon(h, ScrollText),
      [],
      [
        link(
          "sub",
          AppRoute.Running.href({ search }),
          "Running",
          Icon(h, CirclePlay),
          batches > 0
            ? [
                h.span
                  .class("flex items-center gap-1.5 text-xs text-sync tabular-nums")
                  .children(
                    Spinner(h),
                    String(batches),
                    h.span.class("sr-only").children(" in progress"),
                  ),
              ]
            : [],
        ),
      ],
    ),
  );

  return h.div.children(
    settings,
    route._tag === "AuditLog" &&
      AuditLogFilters(h, { key: account, props: { route, fleet, admin: account === "admin" } }),
  );
}
