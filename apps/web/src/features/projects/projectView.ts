import { AsyncResult } from "effect/reactivity";
import { Component, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Dialog } from "#/ui/Dialog.ts";
import { holdsPage } from "#/ui/isEditing.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";

import {
  Message,
  Edit,
  Submission,
  action,
  locked,
  opensDialog,
  isEditorPage,
  type EditorPage,
  type Model,
  type Page,
  type Snapshot,
} from "./directoryModel.ts";
import { projectDeletion } from "./projectDeletion.ts";
import { previewProjects } from "./projectGroupCommands.ts";
import { missingProject, projectPanel } from "./projectPanel.ts";
import { namedProject, type ProjectsRoute } from "./projectSelection.ts";

import type { MachineIcons } from "#/rpc/Hub.ts";

interface Children<OverviewServices, SidebarServices, EditorServices> {
  readonly overview: View.Content<Message, OverviewServices> | null;
  readonly sidebar: View.Content<Message, SidebarServices> | null;
  readonly resources: View.Content<Message, MachineIcons> | null;
  readonly editor: View.Content<Message, EditorServices> | null;
}

const status = Html.ref("Project status", "div");
export const focusStatus = HtmlCommand.focus(status, () => Component.noop);
const heading = Html.ref("Projects", "h1");
export const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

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

function dialogTitle(page: Page) {
  if (isEditorPage(page)) {
    return editorTitle(page);
  }

  if (page._tag === "Delete") {
    return "Delete project?";
  }

  if (page._tag === "CreateSeveral") {
    return "Create projects from repositories";
  }

  return page._tag === "Create" && !page.created ? "Create project" : "Edit project";
}

export function projectView<OverviewServices, SidebarServices, EditorServices>(
  h: Html.H<Message>,
  model: Model,
  {
    owner,
    route,
    result,
  }: {
    owner: string;
    route: ProjectsRoute;
    result: AsyncResult.AsyncResult<Snapshot | null, unknown>;
  },
  children: Children<OverviewServices, SidebarServices, EditorServices>,
) {
  const { edit, page, target } = model;
  const projectId = namedProject(route);
  const denied = edit._tag === "Denied" || AsyncResult.isFailure(result);
  const snapshot = !denied && AsyncResult.isSuccess(result) ? result.value : null;
  const loading = !denied && AsyncResult.isInitial(result);
  const project = snapshot?.projects.find((p) => p.projectId === projectId);
  const dialog = opensDialog(page);

  const floating =
    snapshot &&
    !dialog &&
    (edit._tag === "Saved" ||
      edit._tag === "Saving" ||
      edit._tag === "Arranged" ||
      edit._tag === "Waiting");

  const feedback = [
    h.div
      .attrs({ role: "status", tabindex: "-1" })
      .ref(status)
      .class(
        floating
          ? "floating-notice " + (edit._tag === "Saved" ? "project-saved" : "")
          : "scroll-mt-20 space-y-1 empty:sr-only " + (dialog ? "" : "py-3"),
      )
      .children(
        edit._tag === "PartialLinks" &&
          !denied &&
          h.p.children(
            "Some repositories couldn’t be linked. Check the project before adding the missing links.",
          ),
        edit._tag === "Denied" &&
          edit.saved &&
          h.p.children(
            edit.saved === "Created"
              ? "Project created. Check the icon and group after signing in again."
              : "Name saved. Check the icon and group after signing in again.",
          ),
        denied &&
          "You don't have access to these projects. Sign in again. If a change wasn't confirmed, check whether it was saved before trying again.",
        !denied && snapshot === null && !loading && "Can't reach the hub. Reconnecting…",
        !denied &&
          Edit.match(edit, {
            Denied: () => null,
            Idle: () => null,
            PartialLinks: () => null,
            Problem: ({ text }) => text,
            Uploading: () => "Reading image…",
            Arranged: () => "Updating projects…",
            PartialDetails: ({ text }) => text,
            Saving: () => (dialog ? null : "Saving changes…"),
            Retryable: ({ reason }) =>
              reason === "ProjectNotVisible"
                ? "The project isn't ready yet. Retry in a moment."
                : "Couldn't confirm the change. Retry before leaving this page.",
            Waiting: () =>
              page._tag === "Create"
                ? "Project created. Opening it…"
                : "Changes saved. Updating the project list…",
            Unchanged: () =>
              "No changes made. Check the existing project, repository link or reference for a duplicate.",
            Saved: () => h.p.class("text-clean").children("Changes saved."),
            Conflict: () =>
              page._tag === "Delete"
                ? null
                : "Check for a duplicate. If the saved details have changed, copy your edits, choose Cancel and reopen the latest version.",
            Invalid: () => "The hub refused the change. Check the fields and try again.",
          }),
      ),
    edit._tag === "Retryable" &&
      snapshot !== null &&
      h.button
        .attr(holdsPage, "")
        .class(action)
        .on(
          "click",
          Message.Submitted({ submission: Submission.Project({ command: edit.write.command }) }),
        )
        .children("Retry"),
  ];

  const title = h.h1.class("sr-only").attr("tabindex", "-1").ref(heading).children("Projects");

  if (snapshot === null) {
    return h.div
      .class("flex flex-1 flex-col items-center justify-center px-4 py-16 text-center text-sm")
      .children(title, feedback, loading && pageLoadingMark(h, "Hub"));
  }

  const deleting = page._tag === "Delete" && target !== null;

  const details = page._tag === "Details" || page._tag === "Create";

  const editor =
    dialog &&
    Dialog(h, {
      key: "project",
      fill: details,
      title: dialogTitle(page),
      open: true,
      onClose: Message.Cancelled(),
      editor: isEditorPage(page),
      dismissible: !model.dirty && (!locked(model) || edit._tag === "Waiting"),
      returnFocus: !model.fromList,
      content: [
        h.div
          .class("space-y-4 text-sm", details && "flex min-h-0 flex-1 flex-col")
          .children(
            feedback,
            deleting
              ? projectDeletion(h, model, snapshot, { projectId: target, revision: page.revision })
              : children.editor,
          ),
      ],
    });

  if (route._tag === "Projects") {
    return h.div
      .class("flex flex-1 flex-col text-sm")
      .children(
        title,
        !dialog && h.div.class("mx-auto w-full max-w-repositories px-4 sm:px-8").children(feedback),
        children.overview,
        editor,
      );
  }

  return ListPanelLayout(h, {
    heading: title,
    list: children.sidebar,
    layout: project ? "flush" : "padded",
    panel: [
      h.div
        .key(route.params.projectId)
        .class("details-page")
        .children(
          project === undefined && !dialog && feedback,
          project === undefined
            ? !locked(model) && missingProject(h)
            : projectPanel(h, {
                owner,
                route,
                model,
                project,
                snapshot: previewProjects(snapshot, model.previewGroups ?? undefined),
                feedback: dialog ? null : feedback,
                resources: children.resources,
              }),
        ),
      editor,
    ],
  });
}
