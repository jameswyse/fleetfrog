import { Component, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { holdsPage } from "#/ui/isEditing.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";

import { groupIcon } from "../groups/groupIcon.ts";
import { detailsPage } from "./detailsPage.ts";
import { icon as glyph } from "./directoryIcons.ts";
import {
  Message,
  action,
  locked,
  isEditorPage,
  type EditorPage,
  type Model,
  type Snapshot,
} from "./directoryModel.ts";
import { ProjectTabBar } from "./ProjectTabBar.ts";
import { projectTabContent } from "./projectTabContent.ts";
import { projectTabNames } from "./projectTabs.ts";

import type { Project } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "./projectSelection.ts";

const projectHeading = Html.ref("Selected project", "h2");
const editorHeading = Html.ref("Project editor", "h3");
const tabContent = Html.ref("Project tab", "div");

export const focusProject = HtmlCommand.focus(projectHeading, () => Component.noop);
export const focusEditor = HtmlCommand.focus(editorHeading, () => Component.noop);

export const focusTab = HtmlCommand.focus(tabContent, () => Component.noop, {
  preventScroll: true,
});

export const showProject = HtmlCommand.scrollIntoView(projectHeading, () => Component.noop, {
  block: "nearest",
});

const headingFocus = "scroll-mt-20";

export function missingProject(h: Html.H<Message>) {
  return h.div
    .class("py-16 text-center")
    .children(
      h.h2
        .attr("tabindex", "-1")
        .ref(projectHeading)
        .class("text-xl font-semibold tracking-tight")
        .children("This project isn't in your list"),
      h.p.class("mt-1 text-ink-muted").children("It may have been deleted."),
    );
}

function editorTitle(page: EditorPage) {
  switch (page._tag) {
    case "Repository":
      return "Edit repo";
    case "LinkMany":
      return "Link repos";
    case "Reference":
      return (
        (page.value.editing ? "Edit " : "Add ") +
        (page.value.kind === "Folder" ? "folder" : "service")
      );

    default: {
      const _exhaustive: never = page;

      return _exhaustive;
    }
  }
}

function projectHeader(
  h: Html.H<Message>,
  {
    owner,
    route,
    project,
    snapshot,
    blocked,
    editing,
  }: {
    readonly owner: string;
    readonly route: ProjectRoute;
    readonly project: Project;
    readonly snapshot: Snapshot;
    readonly blocked: boolean;
    readonly editing: boolean;
  },
) {
  const { projectId, name, links } = project;
  const appearance = snapshot.directory.appearances.find((a) => a.projectId === projectId);
  const group = snapshot.directory.groups.find((g) => g.id === appearance?.groupId);
  const edit = Message.Opened({ page: detailsPage(snapshot, project) });

  return h.div
    .class("-mx-4 border-b border-line bg-surface px-4 pt-4 sm:-mx-8 sm:px-8 sm:pt-5")
    .children(
      h.div
        .class(
          "flex min-h-14 items-center gap-x-3 pb-2.5 max-xs:flex-wrap max-xs:gap-y-2 sm:gap-x-4",
        )
        .children(
          h.button
            .class(
              "grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text hover:ring-1 hover:ring-accent",
            )
            .attrs({
              type: "button",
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
            ),
          h.div.class("min-w-0 flex-1 max-xs:basis-full").children(
            group &&
              h.div
                .attr("data-color", group.color ?? "none")
                .class("flex items-center gap-1.5 text-xs font-medium text-ink-muted")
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
            .class(action + " shrink-0 border border-line bg-surface text-ink")
            .attrs({ type: "button" })
            .disabled(blocked)
            .on("click", edit)
            .children(glyph(h, "edit"), h.span.class("max-sm:sr-only").children("Edit project")),
        ),
      ProjectTabBar(h, {
        key: "tabs",
        props: {
          owner,
          projectId,
          current: route.search.tab ?? null,
          repositories: links.length,
          inEditor: editing && !blocked,
        },
        onEmit: { LeftEditor: () => Message.Cancelled() },
      }),
    );
}

export function projectPanel<EditorServices>(
  h: Html.H<Message>,
  options: {
    readonly owner: string;
    readonly route: ProjectRoute;
    readonly model: Model;
    readonly project: Project;
    readonly snapshot: Snapshot;
    readonly feedback: View.Input<Message>;
    readonly resources: View.Content<Message> | null;
    readonly editor: View.Content<Message, EditorServices> | null;
  },
) {
  const { owner, route, model, project, snapshot, feedback, resources, editor } = options;
  const { page } = model;
  const { tab } = route.search;
  const blocked = locked(model);
  const editing = isEditorPage(page);

  return h.div.class(clearsAppHeader).children(
    projectHeader(h, { owner, route, project, snapshot, blocked, editing }),
    feedback,
    !editing
      ? h.div
          .key(tab ?? "overview")
          .ref(tabContent)
          .attrs({
            tabindex: "-1",
            role: "region",
            "aria-label": tab === undefined ? "Overview" : projectTabNames[tab],
          })
          .class("mx-auto max-w-repositories pt-4 focus-visible:outline-none sm:pt-5")
          .children(projectTabContent(h, { owner, route, project, snapshot, blocked, resources }))
      : h.div
          .key("editor")
          .attr(holdsPage, "")
          .class("mx-auto w-full max-w-xl space-y-5 pt-6")
          .children(
            h.h3
              .class(headingFocus + " text-xl font-semibold tracking-tight")
              .attr("tabindex", "-1")
              .ref(editorHeading)
              .children(editorTitle(page)),
            editor,
          ),
  );
}
