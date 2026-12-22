import { SecureRandom } from "effect/crypto";
import { Component, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { cancelButton } from "./cancelButton.ts";
import { detailsPage } from "./detailsPage.ts";
import { icon as glyph } from "./directoryIcons.ts";
import {
  Message,
  Page,
  Submission,
  action,
  primary,
  locked,
  editing as editingProject,
  type ShownModel,
  type Snapshot,
} from "./directoryModel.ts";
import { GroupList } from "./GroupList.ts";
import { badge } from "./IconPicker.ts";
import { groupLabel, projectName } from "./projectLabels.ts";

import type { Project } from "@fleetfrog/protocol/projects";

export type Children = {
  links: View.Content<Message> | null;
  list: View.Content<Message> | null;
  editor: View.Content<Message> | null;
};
const projectHeading = Html.ref("Selected project", "h2");
export const focusProject = HtmlCommand.focus(projectHeading, () => Component.noop);

function projectMark(h: Html.H<Message>) {
  return h.div
    .attr("aria-hidden", "true")
    .class("relative mx-auto flex h-24 w-48 items-center justify-center text-accent-text")
    .children(
      h.span.class("absolute inset-x-4 border-t-2 border-dashed border-accent/35"),
      h.span
        .class(
          "absolute left-1 -rotate-12 rounded-xl border border-line bg-surface p-3 [&>svg]:size-5",
        )
        .children(glyph(h, "branch")),
      h.span
        .class(
          "relative rounded-2xl bg-accent-soft p-4 ring-4 ring-canvas [&>svg]:size-9 [&>svg]:stroke-[1.5]",
        )
        .children(glyph(h, "project")),
      h.span
        .class(
          "absolute right-1 rotate-12 rounded-xl border border-line bg-surface p-3 [&>svg]:size-5",
        )
        .children(glyph(h, "folder")),
    );
}

function firstProject(h: Html.H<Message>) {
  return h.div.class("mx-auto max-w-md text-center").children(
    projectMark(h),
    h.h2
      .class("mt-4 text-2xl font-semibold tracking-tight")
      .attr("tabindex", "-1")
      .ref(projectHeading)
      .children("Create your first project"),
    h.p
      .class("mx-auto mt-2 max-w-sm text-base text-balance text-ink-muted")
      .children("A project brings related repos, services and folders together."),
    h.div
      .class("mx-auto mt-6 flex max-w-60 flex-col justify-center gap-3 sm:max-w-none sm:flex-row")
      .children(
        h.button
          .class(primary + " min-h-11")
          .on("click", Message.Opened({ page: Page.Create({ groupId: null }) }))
          .children(glyph(h, "plus"), "Create project"),
      ),
  );
}

export function projectPanel(
  h: Html.H<Message>,
  model: ShownModel,
  project: Project | undefined,
  snapshot: Snapshot,
  children: Children,
) {
  const { page, managing } = model;

  const blocked = locked(model);

  const name = Page.match(page, {
    Browse: () => project?.name ?? "Projects",
    Group: ({ original }) => (original ? "Edit group" : "Create group"),
    Groups: () => "Project groups",
    Details: () => "Edit project",
    Delete: () => "Delete project?",
    Create: ({ created }) => (created ? "Edit project" : "Create project"),
    Repository: () => "Edit repository",
    LinkMany: () => "Link repositories",
    Reference: ({ value }) =>
      (value.editing ? "Edit " : "Add ") + (value.kind === "Folder" ? "folder" : "service"),
  });

  if (page._tag === "Groups" || page._tag === "Group") {
    return h.div
      .class("mx-auto w-full max-w-2xl space-y-5")
      .children(
        h.h2
          .attr("tabindex", "-1")
          .ref(projectHeading)
          .class("text-2xl font-semibold tracking-tight")
          .children(name),
        page._tag === "Groups"
          ? GroupList(h, { props: { snapshot, blocked }, onEmit: (event) => event })
          : children.editor,
      );
  }

  const appearance = snapshot.directory.appearances.find((a) => a.projectId === project?.projectId);

  if (page._tag === "Create") {
    return h.div
      .class("mx-auto w-full max-w-md space-y-5 text-center")
      .children(
        projectMark(h),
        h.h2
          .attr("tabindex", "-1")
          .ref(projectHeading)
          .class("text-2xl font-semibold tracking-tight")
          .children(name),
        children.editor,
      );
  }

  const group = snapshot.directory.groups.find((g) => g.id === appearance?.groupId);
  const overview = !editingProject(model);

  if (!project) {
    return blocked ? null : firstProject(h);
  }

  function body() {
    if (page._tag === "Delete" && project) {
      const changed =
        !blocked && (project.revision !== page.revision || model.edit._tag === "Conflict");

      return h.div.class("max-w-lg space-y-5").children(
        changed
          ? h.p
              .attr("role", "alert")
              .children(
                "This project changed or was deleted. Cancel and review the latest project list.",
              )
          : h.p
              .class("leading-relaxed")
              .children(
                "You can’t undo this. FleetFrog removes the project and its links. Your files, external services and imported history stay intact.",
              ),
        h.div.class("flex flex-wrap items-center gap-3").children(
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
          !changed &&
            h.button
              .class(
                "min-h-10 rounded-md bg-danger px-3 font-medium text-surface disabled:opacity-60",
              )
              .disabled(blocked)
              .on("click", () =>
                Message.Submitted({
                  submission: Submission.Project({
                    command: {
                      _tag: "Delete",
                      projectId: project.projectId,
                      revision: page.revision,
                      commandId: SecureRandom.uuidV4Unsafe(),
                    },
                  }),
                }),
              )
              .children("Delete project"),
        ),
      );
    }

    return overview ? children.links : children.editor;
  }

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
              "grid size-12 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text hover:ring-1 hover:ring-accent [&>*]:size-7",
            )
            .attrs({ title: "Edit project details", "aria-label": "Edit project details" })
            .disabled(blocked)
            .on("click", Message.Opened({ page: detailsPage(snapshot, project) }))
            .children(badge(h, appearance?.icon ?? null, "project")),
        h.div.class("min-w-0 flex-1 basis-40").children(
          overview &&
            group &&
            h.div
              .attr("data-color", group.color ?? "none")
              .class("mb-0.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted")
              .children(
                h.span.class("group-mark [&>*]:size-3.5").children(badge(h, group.icon, "folder")),
                groupLabel(group),
              ),
          h.h2
            .class(
              "min-w-0 scroll-mt-48 text-xl font-semibold tracking-tight lg:scroll-mt-20 " +
                (overview ? "sm:text-2xl" : ""),
            )
            .attrs({ tabindex: "-1" })
            .ref(projectHeading)
            .children(name),
        ),
        page._tag !== "Delete" &&
          h.div.class("ml-auto flex flex-wrap items-center gap-2").children(
            h.button
              .class(action)
              .disabled(blocked)
              .on("click", Message.OpenedHistory())
              .children(
                "Browse sessions",
                h.span
                  .class("sr-only")
                  .children(" for " + projectName(snapshot, project.projectId)),
              ),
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
    body(),
  );
}
