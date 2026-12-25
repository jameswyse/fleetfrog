import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { settingsPage } from "#/app/redirectFor.ts";
import { AppRoute, besideSettingsMenu } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { Role } from "@fleetfrog/protocol/domain/user";

interface Section {
  readonly href: string;
  readonly label: string;
  readonly current?: boolean;
}

const Message = UiSchema.TaggedEnum({ ChangedMenu: { open: Schema.Boolean } });

export const MainNavigation = Html.component({
  name: "MainNavigation",
  props: Schema.Struct({
    route: AppRoute,
    account: Schema.Union([Role, Schema.Literal("Open")]),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ open: false }),
  update: { ChangedMenu: ($, { open }) => $.evolve({ open }) },
  view: (h, { open }) => {
    const { route, account } = h.props;
    const path = AppRoute.printPath(route);
    const signedIn = account !== "Open";

    const isCurrent = ({ href, current = path === href || path.startsWith(href + "/") }: Section) =>
      current;

    const sections: ReadonlyArray<Section> = [
      account !== "user" && { href: AppRoute.Fleet.href(), label: "Fleet" },
      signedIn && { href: AppRoute.Projects.href(), label: "Projects" },
      { href: AppRoute.Repositories.href(), label: "Repos" },
      signedIn && { href: AppRoute.Library.href(), label: "Library" },
      signedIn && { href: AppRoute.Sessions.href(), label: "Sessions" },
      signedIn && { href: AppRoute.Usage.href(), label: "Usage" },
      { href: settingsPage(account), current: besideSettingsMenu(route), label: "Settings" },
    ].filter((section) => section !== false);

    const nav = (listClass: string, linkClass: string) =>
      h.nav.attr("aria-label", "Main").children(
        h.ul.class(listClass).children(
          sections.map((section) =>
            h.li.key(section.label).children(
              h.a
                .attrs({
                  href: section.href,
                  "aria-current": isCurrent(section) ? "page" : undefined,
                })
                .on("click", Message.ChangedMenu({ open: false }))
                .class(linkClass)
                .children(section.label),
            ),
          ),
        ),
      );

    const shown = sections.find(isCurrent)?.label;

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
          label: shown === undefined ? "Menu" : `${shown}, menu`,
          open,
          onOpenChange: (next) => Message.ChangedMenu({ open: next }),
          align: "start",
          triggerClass:
            "flex min-h-11 max-w-full items-center gap-1.5 rounded-md px-2 text-base font-semibold max-xs:gap-0.5 max-xs:px-0 hover:bg-surface-raised",
          trigger: [
            h.span
              .class("overflow-hidden text-ellipsis whitespace-nowrap")
              .children(shown ?? "Menu"),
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
