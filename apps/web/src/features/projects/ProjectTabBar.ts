import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { PageTabs } from "#/ui/PageTabs.ts";

import { CountItems } from "../library/libraryQueries.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
import { noText } from "../sessions/sessionList.ts";
import { ReadProblems, problemsOf } from "./problemQueries.ts";
import { projectTabNames, ProjectTab } from "./projectTabs.ts";

const Message = UiSchema.TaggedEnum({
  Resized: { phone: Schema.Boolean },
  Toggled: { open: Schema.Boolean },
});

export const ProjectTabBar = Html.component({
  name: "ProjectTabBar",
  props: Schema.Struct({
    ...problemsOf,
    current: Schema.NullOr(ProjectTab),
    repositories: Schema.Int,
  }),
  model: Schema.Struct({ phone: Schema.Boolean, open: Schema.Boolean }),
  message: Message,
  queries: {
    problems: {
      query: ReadProblems,
      args: ({ props: { owner, projectId }, model: { phone, open } }) =>
        phone && !open ? undefined : { owner, projectId },
    },
    library: {
      query: CountItems,
      args: ({ props: { owner }, model: { phone, open } }) =>
        phone && !open ? undefined : { owner, text: noText },
    },
  },
})
  .make({
    init: () => ({ phone: false, open: false }),
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
    ],
    onPropsChange: ({ current, projectId }, previous) =>
      current !== previous.current || projectId !== previous.projectId
        ? Message.Toggled({ open: false })
        : undefined,
    update: {
      Resized: ($, { phone }) => $.evolve({ phone, open: false }),
      Toggled: ($, { open }) => $.evolve({ open }),
    },
    view: (h, { phone, open }) => {
      const { projectId, current, repositories } = h.props;
      const problems = loadedValue(h.queries.problems);
      const library = loadedValue(h.queries.library);

      const totals: Partial<Record<ProjectTab, number | null>> = {
        problems: problems?.filter(({ status }) => status === "open").length ?? null,
        repositories,
        library:
          library &&
          library
            .filter(({ project }) => project === projectId)
            .reduce((sum, { items }) => sum + items, 0),
      };

      const tabs = [
        {
          label: "Overview",
          href: AppRoute.Project.href({ params: { projectId } }),
          current: current === null,
        },
        ...ProjectTab.literals.map((tab) => ({
          label: projectTabNames[tab],
          href: AppRoute.Project.href({ params: { projectId }, search: { tab } }),
          current: current === tab,
          ...(tab in totals && { total: totals[tab] }),
        })),
      ];

      if (!phone) {
        return PageTabs(h, { label: "Project", tabs });
      }

      const label = current === null ? "Overview" : projectTabNames[current];

      return Menu(h, {
        key: "project-sections",
        label: label + ", project sections",
        open,
        onOpenChange: (next) => Message.Toggled({ open: next }),
        triggerClass:
          "flex min-h-11 max-w-full items-center gap-1.5 rounded-md border border-line bg-surface px-3 font-medium hover:bg-surface-raised wrap-anywhere max-xs:px-2",
        trigger: [label, Icon(h, ChevronDown, "shrink-0 text-ink-muted")],
        content: [
          h.nav.attr("aria-label", "Project").children(
            tabs.map((tab) =>
              h.a
                .key(tab.label)
                .attrs({ href: tab.href, "aria-current": tab.current ? "page" : undefined })
                .on("click", Message.Toggled({ open: false }))
                .class(
                  menuItemClass,
                  "min-h-11 justify-between wrap-anywhere aria-[current=page]:bg-accent-soft aria-[current=page]:font-semibold aria-[current=page]:text-accent-text",
                )
                .children(
                  tab.label,
                  "total" in tab &&
                    h.span.class("tabular-nums text-ink-muted").children(String(tab.total ?? "…")),
                ),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([ReadProblems.layer, CountItems.layer]));
