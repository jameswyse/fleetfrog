import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { Role } from "@fleetfrog/protocol/domain/user";

const Message = UiSchema.TaggedEnum({ ChangedMenu: { open: Schema.Boolean } });

const updatesAvailable = ", updates available";

export const MainNavigation = Html.component({
  name: "MainNavigation",
  props: Schema.Struct({
    route: AppRoute,
    account: Schema.Union([Role, Schema.Literal("Open")]),
    agentsBehind: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ open: false }),
  update: { ChangedMenu: ($, { open }) => $.evolve({ open }) },
  view: (h, { open }) => {
    const { route, account, agentsBehind } = h.props;
    const path = AppRoute.printPath(route);
    const signedIn = account !== "Open";

    const isCurrent = (href: string) => path === href || path.startsWith(href + "/");

    const sections = [
      account !== "user" && {
        href: AppRoute.Fleet.href(),
        label: "Fleet",
        notice: agentsBehind,
      },
      signedIn && { href: AppRoute.Projects.href(), label: "Projects" },
      signedIn && { href: AppRoute.Library.href(), label: "Library" },
      signedIn && { href: AppRoute.Usage.href(), label: "Usage" },
      signedIn && { href: AppRoute.Sessions.href(), label: "Sessions" },
      { href: AppRoute.Repositories.href(), label: "Repos" },
      { href: AppRoute.Settings.href(), label: "Settings" },
    ].filter((section) => section !== false);

    const noticeDot = () =>
      h.span.attr("aria-hidden", "true").class("size-1.5 shrink-0 rounded-full bg-changes");

    const nav = (listClass: string, linkClass: string) =>
      h.nav.attr("aria-label", "Main").children(
        h.ul.class(listClass).children(
          sections.map(({ href, label, notice }) =>
            h.li.key(href).children(
              h.a
                .attrs({ href, "aria-current": isCurrent(href) ? "page" : undefined })
                .on("click", Message.ChangedMenu({ open: false }))
                .class(linkClass)
                .children(
                  label,
                  notice && noticeDot(),
                  notice && h.span.class("sr-only").children(updatesAvailable),
                ),
            ),
          ),
        ),
      );

    const shown = sections.find(({ href }) => isCurrent(href))?.label;
    const noticed = sections.some(({ notice }) => notice);

    return h.div.class("min-w-0 md:shrink-0").children(
      h.div
        .class("max-md:hidden")
        .children(
          nav(
            "flex gap-1",
            "flex items-center gap-1.5 rounded-md px-2 py-1.5 xl:px-3 text-sm text-ink-muted hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-surface-raised aria-[current=page]:text-ink",
          ),
        ),
      h.div.class("md:hidden").children(
        Menu(h, {
          key: "sections",
          label:
            (shown === undefined ? "Menu" : `${shown}, menu`) + (noticed ? updatesAvailable : ""),
          open,
          onOpenChange: (next) => Message.ChangedMenu({ open: next }),
          align: "start",
          triggerClass:
            "flex min-h-11 max-w-full items-center gap-1.5 rounded-md px-2 text-base font-semibold hover:bg-surface-raised",
          trigger: [
            h.span.class("truncate").children(shown ?? "Menu"),
            noticed && noticeDot(),
            Icon(h, ChevronDown, "text-ink-muted"),
          ],
          content: [
            nav(
              "",
              menuItemClass + " aria-[current=page]:bg-accent-soft aria-[current=page]:font-medium",
            ),
          ],
        }),
      ),
    );
  },
});
