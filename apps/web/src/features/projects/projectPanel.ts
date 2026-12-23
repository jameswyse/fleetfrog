import { Component, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { PickedIcon } from "#/ui/PickedIcon.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";

import { groupIcon } from "../groups/groupIcon.ts";
import { RecentItems } from "../library/RecentItems.ts";
import { RecentSessions } from "../sessions/RecentSessions.ts";
import { detailsPage } from "./detailsPage.ts";
import { icon as glyph } from "./directoryIcons.ts";
import {
  Message,
  Page,
  action,
  primary,
  locked,
  opensDialog,
  type Model,
  type Snapshot,
} from "./directoryModel.ts";
import { projectName } from "./projectLabels.ts";
import { ProjectProblems } from "./ProjectProblems.ts";
import { ProjectRecords } from "./ProjectRecords.ts";

import type { Project } from "@fleetfrog/protocol/projects";

const projectHeading = Html.ref("Selected project", "h2");
export const focusProject = HtmlCommand.focus(projectHeading, () => Component.noop);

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

export function projectPanel<UsageServices, EditorServices>(
  h: Html.H<Message>,
  owner: string,
  model: Model,
  project: Project,
  snapshot: Snapshot,
  children: {
    links: View.Content<Message> | null;
    usage: View.Content<Message, UsageServices> | null;
    editor: View.Content<Message, EditorServices> | null;
  },
) {
  const { page, managing } = model;

  const blocked = locked(model);

  const name = Page.match(page, {
    Browse: () => project.name,
    Details: () => project.name,
    Create: () => project.name,
    CreateSeveral: () => project.name,
    Delete: () => project.name,
    Repository: () => "Edit repository",
    LinkMany: () => "Link repositories",
    Reference: ({ value }) =>
      (value.editing ? "Edit " : "Add ") + (value.kind === "Folder" ? "folder" : "service"),
  });

  const appearance = snapshot.directory.appearances.find((a) => a.projectId === project.projectId);

  const group = snapshot.directory.groups.find((g) => g.id === appearance?.groupId);
  const overview = page._tag === "Browse" || opensDialog(page);

  return h.div.class(overview ? "space-y-6" : "mx-auto w-full max-w-xl space-y-5").children(
    h.div
      .class(
        overview
          ? "-mx-4 flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line bg-surface px-4 py-5 sm:-mx-8 sm:px-8 sm:py-6"
          : "flex flex-wrap items-center gap-2",
      )
      .children(
        overview &&
          h.button
            .class(
              "grid size-12 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text hover:ring-1 hover:ring-accent",
            )
            .attrs({ title: "Edit project details", "aria-label": "Edit project details" })
            .disabled(blocked)
            .on("click", Message.Opened({ page: detailsPage(snapshot, project) }))
            .children(
              PickedIcon(h, {
                key: project.projectId,
                icon: appearance?.icon ?? null,
                fallback: "project",
                className: "size-7",
              }),
            ),
        h.div.class("min-w-0 flex-1 basis-40").children(
          overview &&
            group &&
            h.div
              .attr("data-color", group.color ?? "none")
              .class("mb-0.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted")
              .children(groupIcon(h, group, "size-3.5"), group.name),
          h.h2
            .class(
              "min-w-0 scroll-mt-48 text-xl font-semibold tracking-tight lg:scroll-mt-20 " +
                (overview ? "sm:text-2xl" : ""),
            )
            .attrs({ tabindex: "-1" })
            .ref(projectHeading)
            .children(name),
        ),
        h.div.class("ml-auto flex flex-wrap items-center gap-2").children(
          overview &&
            h.button
              .class(action + " border border-line bg-surface text-ink")
              .disabled(blocked)
              .on("click", Message.Opened({ page: detailsPage(snapshot, project) }))
              .children(glyph(h, "edit"), "Edit project"),
          overview &&
            h.button
              .class(managing ? primary : action + " border border-line bg-surface text-ink")
              .disabled(blocked)
              .on("click", Message.ToggledManagement())
              .children(glyph(h, managing ? "done" : "edit"), managing ? "Done" : "Manage links"),
        ),
        !overview &&
          h.p.class("basis-full text-ink-muted").children(projectName(snapshot, project.projectId)),
        overview &&
          managing &&
          h.code.class("basis-full text-xs text-ink-muted").children(project.projectId),
      ),
    overview
      ? [
          ProjectRecords(h, {
            key: "records-" + project.projectId,
            props: { owner, projectId: project.projectId, machines: snapshot.machines },
          }),
          ProjectProblems(h, {
            key: "problems-" + project.projectId,
            props: { owner, projectId: project.projectId, machines: snapshot.machines },
          }),
          RecentItems(h, {
            key: "items-" + project.projectId,
            props: { owner, project: ProjectId.make(project.projectId) },
          }),
          h.div
            .class(
              "space-y-6 peer-aria-busy/items:hidden peer-aria-busy/problems:hidden peer-aria-busy/records:hidden",
            )
            .children(
              RecentSessions(h, {
                key: "sessions-" + project.projectId,
                props: {
                  owner,
                  project: ProjectId.make(project.projectId),
                  machines: snapshot.machines,
                },
              }),
              children.links,
              children.usage,
            ),
        ]
      : children.editor,
  );
}
