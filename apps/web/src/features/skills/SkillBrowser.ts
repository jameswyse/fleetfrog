import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Folder, FolderOpen, Pencil } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { ItemName } from "@fleetfrog/protocol/skills/skillSet";

import { fileIcon } from "./fileName.ts";
import { groupSkills, ListedSkill, matchesSearch } from "./listedSkills.ts";
import { showInvisibleInPath } from "./showInvisible.ts";
import { groupLabels } from "./skillLabels.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
});

const searchRef = Html.ref("Skill search", "input");

export const SkillBrowser = Html.component({
  name: "SkillBrowser",
  props: Schema.Struct({
    skills: Schema.Array(ListedSkill),
    name: ItemName,
    file: Schema.String,
  }),
  model: Schema.Struct({ search: Schema.String }),
  message: Message,
}).make({
  init: () => ({ search: "" }),
  update: {
    Searched: ($, { search }) => $.evolve({ search }),
    RequestedSearch: ($) =>
      $.run(
        HtmlCommand.focus(searchRef, () => Component.noop),
        HtmlCommand.select(searchRef, () => Component.noop),
      ),
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
  ],
  view: (h, { search }) => {
    const { skills, name: open, file } = h.props;

    const groups = groupSkills(
      skills.filter((skill) => matchesSearch(skill, search)),
      undefined,
    );

    const skillRow = ({ name, group, item, change }: ListedSkill) => {
      const current = name === open;
      const files = current && group !== "instructions" ? item.files : [];

      return h.li.key(name).children(
        h.a
          .attrs({
            href: AppRoute.Skill.href({ params: { name } }),
            "aria-current": current ? "page" : undefined,
          })
          .class("flex min-h-9 items-center gap-2.5 py-1 " + sidebarList.row(current))
          .children(
            Icon(
              h,
              group === "instructions" ? fileIcon(name) : current ? FolderOpen : Folder,
              "group-mark",
            ),
            h.span.class("min-w-0 flex-1 truncate").children(name),
            change && [
              Icon(h, Pencil, "size-3.5 text-sync"),
              h.span.class("sr-only").children("In the draft"),
            ],
          ),
        files.length > 0 &&
          h.ul
            .attr("aria-label", `Files in ${name}`)
            .class("my-0.5 ms-4.5 space-y-0.5 border-s border-line ps-2")
            .children(
              files.map(({ path }) =>
                h.li.key(path).children(
                  h.a
                    .attrs({
                      href: AppRoute.Skill.href({ params: { name }, search: { file: path } }),
                      title: showInvisibleInPath(path),
                      "aria-current": path === file ? "true" : undefined,
                    })
                    .class(
                      "flex min-h-8 items-center gap-2 rounded-md px-2 text-[0.8125rem] text-ink-muted hover:bg-ink/5 hover:text-ink aria-[current]:bg-accent-soft aria-[current]:font-medium aria-[current]:text-accent-text",
                    )
                    .children(
                      Icon(h, fileIcon(path), "size-3.5"),
                      h.span.class("truncate").children(showInvisibleInPath(path)),
                    ),
                ),
              ),
            ),
      );
    };

    return h.nav
      .attr("aria-label", "Skills and instructions")
      .class("flex max-h-[calc(100dvh-var(--app-header-height))] flex-col")
      .children(
        h.div.class(sidebarList.toolbar).children(
          SearchBox(h, {
            inputRef: searchRef,
            label: "Find a skill or file",
            placeholder: "Find a skill or file",
            value: search,
            className: "flex-1",
            onSearch: (text) => Message.Searched({ search: text }),
            onClear: Message.Searched({ search: "" }),
          }),
        ),
        h.div.class(sidebarList.scroller).children(
          groups.map(({ group, items }) =>
            h.section
              .key(group)
              .attrs({
                "aria-label": groupLabels[group].label,
                "data-color": groupLabels[group].color,
              })
              .class(sidebarList.group)
              .children(
                h.h2
                  .class(
                    "mb-0.5 flex min-h-8 items-center gap-2.5 px-2.5 text-[0.8125rem] font-semibold text-ink-muted",
                  )
                  .children(
                    Icon(h, groupLabels[group].icon, "group-mark"),
                    groupLabels[group].label,
                    h.span.class(sidebarList.headingCount).children(String(items.length)),
                  ),
                h.ul.class(sidebarList.rows).children(items.map(skillRow)),
              ),
          ),
          groups.length === 0 &&
            h.p
              .attr("role", "status")
              .class("px-4 py-6 text-center text-ink-muted")
              .children("No matches"),
        ),
      );
  },
});
