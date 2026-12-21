import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";

import { icon as glyph } from "./directoryIcons.ts";
import {
  Page,
  Message,
  Edit,
  Submission,
  action,
  locked,
  type Model,
  type Snapshot,
} from "./directoryModel.ts";
import { projectPanel, type Children } from "./projectPanel.ts";

const status = Html.ref("Project status", "div");
export const focusStatus = HtmlCommand.focus(status, () => Component.noop);
const heading = Html.ref("Projects", "h1");
export const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

function loading(h: Html.H<Message>, label: string) {
  return h.div
    .class("flex flex-col items-center gap-4 font-medium text-ink-muted")
    .children(
      h.div
        .class("relative grid size-16 place-items-center text-accent-text [&>svg]:size-7")
        .children(
          h.span.class(
            "absolute inset-0 rounded-full border-[3px] border-accent/15 border-t-accent motion-safe:animate-spin",
          ),
          glyph(h, "project"),
        ),
      label,
    );
}

export function projectView(
  h: Html.H<Message>,
  model: Model,
  result: AsyncResult.AsyncResult<Snapshot | null, unknown>,
  children: Children,
) {
  const { edit } = model;
  const denied = edit._tag === "Denied" || AsyncResult.isFailure(result);
  const snapshot = !denied && AsyncResult.isSuccess(result) ? result.value : null;
  const project = snapshot?.projects.find((p) => p.projectId === model.projectId);

  const creating = model.page._tag === "Create";

  const savingCreation =
    creating && (edit._tag === "Saving" || edit._tag === "Applying" || edit._tag === "Waiting");

  const waitingForCreation = !denied && model.page._tag === "Create" && edit._tag === "Waiting";
  const details = model.page._tag === "Details";

  const groups = model.page._tag === "Groups" || model.page._tag === "Group";
  const populated = !groups && !creating && snapshot !== null && snapshot.projects.length > 0;

  const centered = !snapshot || creating || (!populated && model.page._tag === "Browse");

  const copied = edit._tag === "Clipboard" ? edit.success : null;

  const floating =
    snapshot &&
    !savingCreation &&
    !details &&
    (edit._tag === "Saved" ||
      edit._tag === "Saving" ||
      edit._tag === "Arranged" ||
      edit._tag === "Waiting" ||
      copied === true);

  const feedback = [
    h.div
      .attrs({ role: "status", tabindex: "-1" })
      .ref(status)
      .class(
        floating
          ? "project-notice " + (edit._tag === "Saved" || copied === true ? "project-saved" : "")
          : "scroll-mt-48 space-y-1 empty:sr-only " +
              (project && model.page._tag === "Browse" ? "py-3" : ""),
      )
      .children(
        copied !== null &&
          !denied &&
          h.p.children(
            copied ? "Path copied." : "Couldn’t copy. Select the path and copy it manually.",
          ),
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
          "You don't have access to these projects. Sign in again. If you lost a reply, check whether your change was saved before trying again.",
        !denied &&
          snapshot === null &&
          (AsyncResult.isInitial(result)
            ? loading(h, "Loading projects…")
            : "Can't reach the hub. Reconnecting…"),
        !denied &&
          Edit.match(edit, {
            Denied: () => null,
            Idle: () => null,
            Clipboard: () => null,
            PartialLinks: () => null,
            Problem: ({ text }) => text,
            Uploading: () => "Reading image…",
            Arranged: () => "Updating projects…",
            Applying: () => (creating ? loading(h, "Creating project…") : null),
            Saving: () =>
              creating ? loading(h, "Creating project…") : details ? null : "Saving changes…",
            Retryable: ({ reason }) =>
              reason === "ProjectNotVisible"
                ? "The project list is catching up. Retry in a moment."
                : "The hub didn't confirm the change. Retry before leaving this page to check whether it was saved.",
            Waiting: () =>
              creating && snapshot
                ? loading(h, "Opening project…")
                : "Changes saved. Waiting for the project list to catch up…",
            Unchanged: () =>
              "No changes made. Check the existing project, repository link or reference for a duplicate.",
            Saved: () => h.p.class("text-clean").children("Changes saved."),
            Conflict: () =>
              model.page._tag === "Delete"
                ? null
                : "Check for a duplicate. If the saved details have changed, copy your edits, choose Cancel and reopen the latest version.",
            Invalid: () => "The hub refused the change. Check the fields and try again.",
          }),
      ),
    edit._tag === "Retryable" &&
      snapshot !== null &&
      h.button
        .class(action)
        .on(
          "click",
          Message.Submitted({ submission: Submission.Project({ command: edit.command }) }),
        )
        .children("Retry"),
  ];

  return ListPanelLayout(h, {
    heading: h.h1
      .class("sr-only")
      .attr("tabindex", "-1")
      .ref(heading)
      .children(groups ? "Project groups" : "Projects"),

    list: populated ? children.list : null,
    layout:
      project && (model.page._tag === "Browse" || details)
        ? "flush"
        : centered
          ? "centered"
          : "padded",
    panel: [
      ...(details && snapshot
        ? [
            h.dialog
              .modal(true)
              .attr("aria-label", "Edit project")
              .class(
                "m-auto max-h-[92dvh] w-[min(30rem,94vw)] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-5 text-sm text-ink shadow-xl backdrop:bg-black/45 sm:p-6",
              )
              .on("cancel", () => (locked(model) ? undefined : Message.Cancelled()))
              .children(
                h.h2.class("mb-4 text-xl font-semibold tracking-tight").children("Edit project"),
                feedback,
                children.editor,
              ),
          ]
        : feedback),
      waitingForCreation
        ? h.button.class(action).on("click", Message.Cancelled()).children("Back to projects")
        : snapshot &&
          !savingCreation &&
          projectPanel(
            h,
            details ? { ...model, page: Page.Browse() } : model,
            project,
            snapshot,
            children,
          ),
    ],
  });
}
