import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown, Settings } from "lucide";

import { AppRoute, besideSettingsMenu } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { Role } from "@fleetfrog/protocol/domain/user";

interface Section {
  readonly href: string;
  readonly label: string;
  readonly current?: boolean;
}

const Access = Schema.Union([Role, Schema.Literal("Open")]);
type Access = typeof Access.Type;

const hiddenWithMenu = (account: Access) =>
  account === "admin" ? "@max-[51rem]/page:hidden" : "max-md:hidden";

const hiddenWithLinks = (account: Access) =>
  account === "admin" ? "@min-[51rem]/page:hidden" : "md:hidden";

export function SettingsLink<M>(
  h: Html.H<M>,
  { route, account }: { route: AppRoute; account: Access },
) {
  return h.a
    .attrs({
      href: AppRoute.About.href(),
      "aria-label": "Settings",
      "aria-current": besideSettingsMenu(route) ? "page" : undefined,
      title: "Settings",
    })
    .class(
      "relative grid size-10 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-surface-raised aria-[current=page]:text-ink aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-2 aria-[current=page]:after:bottom-0.5 aria-[current=page]:after:h-0.5 aria-[current=page]:after:bg-accent pointer-coarse:size-11",
      hiddenWithMenu(account),
    )
    .children(Icon(h, Settings, "size-5"));
}

const Message = UiSchema.TaggedEnum({ ChangedMenu: { open: Schema.Boolean } });

export const MainNavigation = Html.component({
  name: "MainNavigation",
  props: Schema.Struct({
    route: AppRoute,
    account: Access,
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

    const groupsEndingWith = (last: ReadonlyArray<Section>) => {
      const everyGroup: ReadonlyArray<ReadonlyArray<Section | false>> = [
        [
          account !== "user" && { href: AppRoute.Fleet.href(), label: "Fleet" },
          signedIn && { href: AppRoute.Projects.href(), label: "Projects" },
          signedIn && { href: AppRoute.Library.href(), label: "Library" },
          signedIn && { href: AppRoute.Skills.href(), label: "Skills" },
        ],
        [
          { href: AppRoute.Repositories.href(), label: "Repos" },
          account !== "user" && { href: AppRoute.Containers.href(), label: "Containers" },
        ],
        [
          signedIn && { href: AppRoute.Sessions.href(), label: "Sessions" },
          signedIn && { href: AppRoute.Usage.href(), label: "Usage" },
          signedIn && { href: AppRoute.Limits.href(), label: "Limits" },
        ],
        [signedIn && { href: AppRoute.Insights.href(), label: "Insights" }, ...last],
      ];

      return everyGroup.flatMap((group) => {
        const permitted = group.filter((section) => section !== false);

        return permitted.length > 0 ? [permitted] : [];
      });
    };

    const links = groupsEndingWith([]);

    const menuLinks = groupsEndingWith([
      { href: AppRoute.About.href(), current: besideSettingsMenu(route), label: "Settings" },
    ]);

    const nav = (
      groups: typeof links,
      listClass: string,
      dividerClass: string,
      linkClass: string,
    ) =>
      h.nav.attr("aria-label", "Main").children(
        h.ul.class(listClass).children(
          groups.flatMap((group, groupIndex) =>
            group.map((section, index) =>
              h.li
                .key(section.label)
                .class(groupIndex > 0 && index === 0 ? dividerClass : "")
                .children(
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
        ),
      );

    const shown = menuLinks.flat().find(isCurrent)?.label;
    const admin = account === "admin";

    return h.div.class("min-w-0 md:max-lg:flex-1 lg:shrink-0").children(
      h.div
        .class(hiddenWithMenu(account))
        .children(
          nav(
            links,
            admin
              ? "flex items-center justify-between lg:gap-1"
              : "flex items-center gap-2 lg:gap-1",
            "flex items-center max-lg:contents before:mx-0.5 before:h-5 before:w-px before:bg-line lg:before:ms-1.5 lg:before:me-2.5",
            "relative flex items-center rounded-md px-0.5 py-1.5 text-[0.8125rem] lg:px-1 lg:text-sm xl:px-2 2xl:px-3 text-ink-muted hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-surface-raised aria-[current=page]:text-ink aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-1 aria-[current=page]:after:bottom-0.5 aria-[current=page]:after:h-0.5 aria-[current=page]:after:bg-accent lg:aria-[current=page]:after:inset-x-2 xl:aria-[current=page]:after:inset-x-3",
          ),
        ),
      h.div.class(hiddenWithLinks(account)).children(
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
              menuLinks,
              "",
              "mt-1 border-t border-line pt-1",
              menuItemClass +
                " aria-[current=page]:bg-accent-soft aria-[current=page]:font-medium aria-[current=page]:text-accent-text",
            ),
          ],
        }),
      ),
    );
  },
});
