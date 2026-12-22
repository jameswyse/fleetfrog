import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { History } from "../history/History.ts";
import {
  Edit,
  Model,
  Page,
  Message,
  action,
  closed,
  locked,
  acceptsFeedback,
  type Snapshot,
} from "./directoryModel.ts";
import { projectChildren } from "./projectChildren.ts";
import { LiveProjects, Save, Arrange } from "./projectCommands.ts";
import {
  appearanceChange,
  directoryFailure,
  nextLink,
  projectChange,
  rejection,
  revealProject,
  saved,
} from "./projectEdits.ts";
import { focusProject } from "./projectPanel.ts";
import { focusHeading, focusStatus, projectView } from "./projectView.ts";

const initial: Model = {
  ...closed,
  projectId: null,
  screen: "Projects",
  visit: 0,
  managing: false,
  reveal: null,
};

function snapshotOf(result: AsyncResult.AsyncResult<Snapshot | null, unknown>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function afterRemoval(snapshot: Snapshot) {
  return {
    ...closed,
    managing: false,

    screen: "Projects" as const,
    projectId: snapshot.projects[0]?.projectId ?? null,
  };
}

export const Projects = Html.component({
  name: "Projects",
  props: Schema.Struct({
    owner: Schema.String,
    groups: Schema.optionalKey(Schema.Boolean),
    project: Schema.optionalKey(Schema.String),
  }),
  model: Model,
  message: Message,
  restore: false,
  queries: {
    projects: {
      query: LiveProjects,
      args: ({ model, props }) =>
        model.screen === "History" || model.edit._tag === "Denied"
          ? undefined
          : {
              owner: props.owner,
              visit: model.visit,
            },
      onChange: () => Message.Received(),
    },
  },

  children: ({ model, queries }) => projectChildren(model, snapshotOf(queries.projects)),
})
  .make({
    init: ($) =>
      $.set({
        ...initial,
        page: $.props.groups ? Page.Groups() : initial.page,
        projectId: $.props.project ?? null,
      }).run(focusHeading),
    update: {
      OpenedHistory: ($) => $.evolve({ screen: "History" }),
      ClosedHistory: ($) =>
        $.evolve({ screen: "Returning", visit: $.model.visit + 1 }).run(focusHeading),

      Opened: ($, { page, projectId }) => {
        const opened = $.evolve({
          ...closed,
          page,
          projectId: projectId ?? $.model.projectId,
          managing: page._tag === "Browse" ? false : $.model.managing,
        });

        const next =
          $.props.project === undefined || opened.model.projectId === $.props.project
            ? opened
            : opened.run(Command.asNoop(Router.replace(AppRoute, AppRoute.Projects())));

        return page._tag === "Details" || page._tag === "Repository"
          ? next
          : next.run(focusProject);
      },
      Cancelled: ($) =>
        $.evolve({ ...closed, page: $.props.groups ? Page.Groups() : Page.Browse() }).run(
          snapshotOf($.queries.projects) ? focusProject : focusStatus,
        ),
      ToggledManagement: ($) =>
        $.evolve({ ...closed, managing: !$.model.managing }).run(focusProject),
      ChangedFeedback: ($, { edit }) =>
        acceptsFeedback($.model, edit) ? $.evolve({ edit }) : $.model,
      Submitted: ($, { submission }) => {
        const { owner } = $.props;
        const { page, projectId, edit } = $.model;

        if (!snapshotOf($.queries.projects)) {
          return $.model;
        }

        if (locked($.model)) {
          return edit._tag === "Retryable" &&
            submission._tag === "Project" &&
            submission.command.commandId === edit.write.command.commandId
            ? $.evolve({ edit: Edit.Saving() }).run(Save.make({ owner, ...edit.write }))
            : $.model;
        }

        switch (submission._tag) {
          case "Directory": {
            const { change } = submission;

            return $.evolve({
              edit: Edit.Saving(),
              pending: submission,
            }).run(Arrange.make({ owner, change }));
          }

          case "Links": {
            const next = projectId && nextLink(projectId, submission.keys);

            return next
              ? $.evolve({ ...closed, pending: submission, edit: Edit.Saving() }).run(
                  Save.make({ owner, ...next }),
                )
              : $.model;
          }

          case "Details": {
            const { name } = submission;
            const command = projectChange(page, projectId, name);

            if (command) {
              const appearance = appearanceChange(page, submission, command.projectId);

              return $.evolve({ pending: submission, edit: Edit.Saving() }).run(
                Save.make({ owner, command, ...(appearance && { appearance }) }),
              );
            }

            const created = page._tag === "Create" ? page.created : undefined;
            const id = created?.receipt.projectId ?? projectId;
            const change = id && appearanceChange(page, submission, id);

            return change
              ? $.evolve({
                  pending: submission,
                  edit: Edit.Saving(),
                }).run(
                  Arrange.make({ owner, change, ...(created && { receipt: created.receipt }) }),
                )
              : $.evolve(closed).run(focusProject);
          }

          case "Project":
            return $.evolve({ edit: Edit.Saving() }).run(
              Save.make({ owner, command: submission.command }),
            );

          default: {
            const _exhaustive: never = submission;

            return _exhaustive;
          }
        }
      },
      Received: ($) => {
        const snapshot = snapshotOf($.queries.projects);
        const { edit, page, projectId } = $.model;

        if (!snapshot) {
          return $.evolve({ screen: "Projects" });
        }

        const selected = snapshot.projects.find((p) => p.projectId === projectId);

        const progress =
          edit._tag === "Waiting"
            ? snapshot.directory.revision < (edit.directoryRevision ?? 0)
              ? edit
              : saved(snapshot, edit.receipt)
            : edit._tag === "Arranged" && snapshot.directory.revision >= edit.revision
              ? Edit.Saved()
              : edit;

        if (page._tag === "Create" && edit._tag === "Waiting" && progress._tag === "Saved") {
          return $.evolve({
            ...closed,
            projectId: edit.receipt.projectId,
            edit: progress,
            managing: false,
          }).run(focusProject);
        }

        if (
          page._tag !== "Create" &&
          page._tag !== "Groups" &&
          page._tag !== "Group" &&
          projectId &&
          !selected &&
          edit._tag !== "Saving" &&
          edit._tag !== "Retryable"
        ) {
          return $.evolve({ ...afterRemoval(snapshot), reveal: revealProject($.model) }).run(
            focusProject,
          );
        }

        return $.evolve({
          screen: "Projects",
          projectId:
            selected?.projectId ??
            (page._tag === "Create" ? null : projectId) ??
            snapshot.projects[0]?.projectId ??
            null,
          edit: progress,
        });
      },
      FailedDirectory: ($, { error, receipt }) => {
        const { page } = $.model;

        if (error._tag === "Denied") {
          return {
            ...initial,
            edit: Edit.Denied({
              saved: receipt ? (page._tag === "Create" ? "Created" : "Renamed") : null,
            }),
          };
        }

        return $.evolve(directoryFailure($.model, error, receipt)).run(focusStatus);
      },
      SavedDirectory: ($, { revision, receipt }) => {
        const { page } = $.model;
        const current = snapshotOf($.queries.projects);
        const visit = $.model.visit + 1;
        const reveal = revealProject($.model);

        if (
          receipt &&
          (!current ||
            current.directory.revision < revision ||
            saved(current, receipt)._tag === "Waiting")
        ) {
          const creating = page._tag === "Create";

          return $.evolve({
            ...closed,
            visit,
            reveal,
            page: creating ? page : Page.Browse(),
            edit: Edit.Waiting({ receipt, directoryRevision: revision }),
          }).run(creating ? focusStatus : focusProject);
        }

        return $.evolve({
          ...closed,
          visit,
          reveal,
          projectId: receipt?.projectId ?? $.model.projectId,
          page: $.props.groups ? Page.Groups() : Page.Browse(),
          edit:
            current && current.directory.revision >= revision
              ? Edit.Saved()
              : Edit.Arranged({ revision }),
        }).run(focusProject);
      },
      Committed: ($, { receipt }) => {
        const { page, pending } = $.model;
        const creating = page._tag === "Create";
        const snapshot = snapshotOf($.queries.projects);

        if (
          !creating &&
          snapshot &&
          !snapshot.projects.some((p) => p.projectId === receipt.projectId)
        ) {
          return $.evolve({ ...afterRemoval(snapshot), reveal: revealProject($.model) }).run(
            focusProject,
          );
        }

        if (receipt.status === "Unchanged" && pending?._tag !== "Links") {
          return $.evolve({ edit: Edit.Unchanged() }).run(focusStatus);
        }

        const edit = saved(snapshot, receipt);

        const reveal =
          creating || page._tag === "Details" || page._tag === "Delete"
            ? revealProject($.model)
            : $.model.reveal;

        if (page._tag === "Delete" || (creating && edit._tag === "Waiting")) {
          return $.evolve({ edit, reveal, managing: false }).run(focusStatus);
        }

        return $.evolve({
          ...closed,
          projectId: receipt.projectId,
          edit,
          reveal,
          managing: !creating && $.model.managing,
        }).run(focusProject);
      },
      Failed: ($, { _tag, error, ...write }) => {
        const { command } = write;
        const snapshot = snapshotOf($.queries.projects);
        const edit = rejection(write, error);

        if (edit._tag === "Denied") {
          return { ...initial, edit };
        }

        if (
          edit._tag === "Conflict" &&
          command._tag !== "Create" &&
          $.model.page._tag !== "Create" &&
          snapshot &&
          !snapshot.projects.some((p) => p.projectId === command.projectId)
        ) {
          return $.evolve({ ...afterRemoval(snapshot), reveal: revealProject($.model) }).run(
            focusProject,
          );
        }

        if (
          $.model.pending?._tag === "Links" &&
          (edit._tag === "Conflict" || edit._tag === "Invalid")
        ) {
          return $.evolve({ ...closed, edit: Edit.PartialLinks() }).run(focusStatus);
        }

        return $.evolve({ edit }).run(
          command._tag === "Delete" && edit._tag === "Conflict" ? focusProject : focusStatus,
        );
      },
    },
    view: (h, model) => {
      if (model.screen !== "History" || model.projectId === null) {
        return projectView(
          h,
          model,
          model.screen === "Returning" ? AsyncResult.initial(true) : h.queries.projects,
          {
            list: h.children.list(),
            links: h.children.links(),
            editor:
              h.children.details() ??
              h.children.group() ??
              h.children.reference() ??
              h.children.repository() ??
              h.children.picker(),
          },
        );
      }

      const back = h.button
        .class(action)
        .on("click", Message.ClosedHistory())
        .children("Back to project");

      return History(h, {
        props: { owner: h.props.owner, fromProject: model.projectId },
        slots: { back },
        fallback: () =>
          h.div
            .class("space-y-2 p-5")
            .children(
              h.p
                .attr("role", "alert")
                .children("Couldn't open history. Return to the project and try again."),
              back,
            ),
      });
    },
  })
  .pipe(Component.provide([LiveProjects.layer, Save.layer, Arrange.layer]));
