import { Component, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";

import { groupIcon } from "../groups/groupIcon.ts";
import { detailsPage } from "./detailsPage.ts";
import { icon as glyph } from "./directoryIcons.ts";
import { Message, action, locked, type Model, type Snapshot } from "./directoryModel.ts";
import { ProjectTabBar } from "./ProjectTabBar.ts";
import { projectTabContent } from "./projectTabContent.ts";
import { projectTabNames } from "./projectTabs.ts";

import type { MachineIcons } from "#/rpc/Hub.ts";
import type { Project } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "./projectSelection.ts";

const projectHeading = Html.ref("Selected project", "h2");

const tabContent = Html.ref("Project tab", "div");

export const focusProject = HtmlCommand.focus(projectHeading, () => Component.noop);

export const focusTab = HtmlCommand.focus(tabContent, () => Component.noop, {
  preventScroll: true,
});

const headingFocus = "scroll-mt-20";

export function missingProject(h: Html.H<Message>) {
  return h.h2
    .attr("tabindex", "-1")
    .ref(projectHeading)
    .class("py-16 text-center text-xl font-semibold tracking-tight")
    .children("This project isn't in your list");
}

function projectHeader(
  h: Html.H<Message>,
  {
    owner,
    route,
    project,
    snapshot,
    blocked,
  }: {
    readonly owner: string;
    readonly route: ProjectRoute;
    readonly project: Project;
    readonly snapshot: Snapshot;
    readonly blocked: boolean;
  },
) {
  const { projectId, name, links } = project;
  const appearance = snapshot.directory.appearances.find((a) => a.projectId === projectId);
  const group = snapshot.directory.groups.find((g) => g.id === appearance?.groupId);
  const edit = Message.Opened({ page: detailsPage(snapshot, project) });

  return h.div
    .class(
      "-mx-4 border-b border-line bg-surface px-4 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-2 max-md:py-2 sm:-mx-8 sm:px-8 md:pt-5",
    )
    .children(
      h.div
        .class(
          "flex min-w-0 items-center gap-x-3 max-md:flex-1 max-md:basis-40 md:min-h-14 md:pb-2.5 sm:gap-x-4 max-xs:gap-x-1",
        )
        .children(
          h.button
            .class(
              "group-mark relative grid size-11 shrink-0 place-items-center rounded-xl bg-fill hover:ring-1 hover:ring-accent",
            )
            .attrs({
              type: "button",
              "data-color": group?.color ?? "none",
              title: "Edit project details",
              "aria-label": "Edit project details",
            })
            .disabled(blocked)
            .on("click", edit)
            .children(
              PickedIcon(h, {
                key: projectId,
                icon: appearance?.icon ?? null,
                fallback: "project",
                className: "size-6.5",
              }),
              h.span
                .class("absolute -end-1 -bottom-1 rounded-full bg-surface p-0.5 md:hidden")
                .children(glyph(h, "edit")),
            ),
          h.div.class("min-w-0 flex-1").children(
            group &&
              h.div
                .attr("data-color", group.color ?? "none")
                .class("flex items-center gap-1.5 text-xs font-medium text-ink-muted wrap-anywhere")
                .children(groupIcon(h, group, "size-3.5"), group.name),
            h.h2
              .class(
                headingFocus +
                  " min-w-0 text-xl wrap-anywhere leading-tight font-semibold tracking-tight sm:text-2xl",
              )
              .attrs({ tabindex: "-1" })
              .ref(projectHeading)
              .children(name),
          ),
          h.button
            .class(action + " max-md:hidden shrink-0 border border-line bg-surface text-ink")
            .attrs({ type: "button" })
            .disabled(blocked)
            .on("click", edit)
            .children(glyph(h, "edit"), "Edit project"),
        ),
      ProjectTabBar(h, {
        key: "tabs",
        props: {
          owner,
          projectId,
          current: route.search.tab ?? null,
          repositories: links.length,
        },
      }),
    );
}

export function projectPanel(
  h: Html.H<Message>,
  options: {
    readonly owner: string;
    readonly route: ProjectRoute;
    readonly model: Model;
    readonly project: Project;
    readonly snapshot: Snapshot;
    readonly feedback: View.Input<Message>;
    readonly resources: View.Content<Message, MachineIcons> | null;
  },
) {
  const { owner, route, model, project, snapshot, feedback, resources } = options;
  const { tab } = route.search;
  const blocked = locked(model);

  return h.div.class(clearsAppHeader).children(
    projectHeader(h, { owner, route, project, snapshot, blocked }),
    feedback,
    h.div
      .key(tab ?? "overview")
      .ref(tabContent)
      .attrs({
        tabindex: "-1",
        role: "region",
        "aria-label": tab === undefined ? "Overview" : projectTabNames[tab],
      })
      .class("mx-auto max-w-repositories pt-4 focus-visible:outline-none sm:pt-5")
      .children(projectTabContent(h, { owner, route, project, snapshot, blocked, resources })),
  );
}
