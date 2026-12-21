import {
  Archive,
  BrushCleaning,
  CircleFadingArrowUp,
  CirclePlay,
  FolderTree,
  History,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Spinner } from "#/ui/Button.ts";
import { Icon, MachineKindIcon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import {
  sidebarLinkClass,
  sidebarSubmenuClass,
  sidebarSubmenuItemClass,
} from "#/ui/SidebarLayout.ts";
import { agentBehindHub, agentsBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineKind, machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import { HistoryFilters } from "../activity/HistoryFilters.ts";
import { trashEntries } from "../cleanup/trashEntries.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function sidebar<M>(
  h: Html.H<M>,
  route: AppRoute,
  fleet: Fleet | null,
  batches: number,
  owner: string | null,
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

  const count = (n: number, text: string) =>
    n > 0
      ? [
          h.span
            .class("text-xs text-ink-muted tabular-nums")
            .children(String(n), h.span.class("sr-only").children(text)),
        ]
      : [];

  if (route._tag === "Activity" || route._tag === "Running") {
    const { batch: _, ...search } = route.search;

    return h.div.children(
      nav(
        "Activity",
        link(
          "top",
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
        link("top", AppRoute.Activity.href({ search }), "History", Icon(h, History)),
      ),
      route._tag === "Activity" && HistoryFilters(h, { props: { route, fleet } }),
    );
  }

  if (route._tag === "Archive" || route._tag === "Trash") {
    return nav(
      "Cleanup",
      link(
        "top",
        AppRoute.Archive.href(),
        "Archive",
        Icon(h, Archive),
        count(fleet?.archive.reduce((n, r) => n + r.checkouts.length, 0) ?? 0, " archived"),
      ),
      link(
        "top",
        AppRoute.Trash.href(),
        "Trash",
        Icon(h, Trash2),
        count(fleet ? trashEntries(fleet).length : 0, " in the trash"),
      ),
    );
  }

  const update = (label: string) => [
    Icon(h, CircleFadingArrowUp, "text-changes"),
    h.span.class("sr-only").children(", " + label),
  ];

  const behind = fleet ? agentsBehindHub(fleet) : 0;

  return nav(
    "Settings",
    owner !== null && link("top", AppRoute.Groups.href(), "Project groups", Icon(h, FolderTree)),
    link("top", AppRoute.Scanning.href(), "Scanning", Icon(h, RefreshCw)),
    link("top", AppRoute.CleanupSettings.href(), "Cleanup", Icon(h, BrushCleaning)),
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
      AppRoute.Fleet.href(),
      "Fleet",
      Icon(h, Layers),
      behind ? update(plural(behind, "agent update") + " available") : [],
      [
        ...(fleet?.machines ?? []).map((machine) => {
          const online = machine.connection._tag === "Online";

          return link(
            "sub",
            AppRoute.Machine.href({ params: { machineId: machine.id } }),
            machineLabel(machine),
            MachineKindIcon(h, machineKind(machine)),
            [
              ...(fleet && agentBehindHub(machine, fleet.hubVersion)
                ? update("agent update available")
                : []),
              h.span
                .attr("aria-hidden", "true")
                .class("size-2 rounded-full " + (online ? "bg-clean" : "bg-ink-muted/60")),
              h.span.class("sr-only").children(online ? ", online" : ", offline"),
            ],
          );
        }),
        link("sub", AppRoute.Pair.href(), "Pair a machine", Icon(h, Plus)),
      ],
    ),
  );
}
