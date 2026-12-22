import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import {
  Edit,
  Model,
  Page,
  Message,
  closed,
  locked,
  opensDialog,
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
  saved,
} from "./projectEdits.ts";
import { projectGroupCommands } from "./projectGroupCommands.ts";
import { focusProject } from "./projectPanel.ts";
import {
  hasProject,
  leaveProject,
  namedProject,
  openProject,
  overviewRoute,
  ProjectsRoute,
} from "./projectSelection.ts";
import { focusHeading, focusStatus, projectView } from "./projectView.ts";

import type { ProjectCommand } from "@fleetfrog/protocol/projects";

const initial = {
  ...closed,
  visit: 0,
  managing: false,
};

const forgottenEdit =
  "Your last change may not have saved. Open the project you were editing to check it.";

function snapshotOf(result: AsyncResult.AsyncResult<Snapshot | null, unknown>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function needsProject(page: Page) {
  return (
    page._tag === "Details" ||
    page._tag === "Delete" ||
    page._tag === "LinkMany" ||
    page._tag === "Repository" ||
    page._tag === "Reference"
  );
}

function focusesItself(page: Page) {
  return opensDialog(page) || page._tag === "Repository";
}

function changedElsewhere({ page }: Model, command: ProjectCommand, projectId: string | null) {
  return page._tag !== "Create" && command.projectId !== projectId;
}

function showsElsewhere({ target }: Model, projectId: string | null) {
  return target !== null && target !== projectId;
}

function focusPage(route: ProjectsRoute) {
  return route._tag === "Projects" ? focusHeading : focusProject;
}

const afterRemoval = { ...closed, managing: false };

function deletedHere({ page, target }: Model, route: ProjectsRoute) {
  return page._tag === "Delete" && namedProject(route) === target;
}

function leaveRemoved(model: Model, route: ProjectsRoute) {
  return deletedHere(model, route) ? leaveProject(model.overview) : focusPage(route);
}

export const Projects = Html.component({
  name: "Projects",
  props: Schema.Struct({ owner: Schema.String, route: ProjectsRoute }),
  model: Model,
  message: Message,
  restore: false,
  queries: {
    projects: {
      query: LiveProjects,
      args: ({ model, props }) =>
        model.edit._tag === "Denied"
          ? undefined
          : {
              owner: props.owner,
              visit: model.visit,
            },
      onChange: () => Message.Received(),
    },
  },

  children: ({ model, props, queries }) =>
    projectChildren(model, props, snapshotOf(queries.projects)),
})
  .make({
    init: ($) =>
      $.set({
        ...initial,
        overview: overviewRoute({ overview: AppRoute.Projects() }, $.props.route),
      }).run(focusHeading),
    onPropsChange: ({ route }, previous) =>
      Equal.equals(route, previous.route)
        ? undefined
        : Message.ChangedRoute({ previous: previous.route }),
    update: {
      ChangedRoute: ($, { previous }) => {
        const { route } = $.props;
        const { model } = $;
        const named = namedProject(route);
        const moved = named !== namedProject(previous);

        const unconfirmedElsewhere =
          model.edit._tag === "Retryable" &&
          changedElsewhere(model, model.edit.write.command, named);

        const next = {
          ...model,
          overview: overviewRoute(model, previous),
          ...(moved && { managing: false }),
          ...(unconfirmedElsewhere && { ...closed, edit: Edit.Problem({ text: forgottenEdit }) }),
          ...(moved &&
            model.target !== named &&
            !locked(model) &&
            model.edit._tag !== "Denied" &&
            closed),
        };

        const focus =
          moved && (!focusesItself(next.page) || showsElsewhere(next, named))
            ? [focusPage(route)]
            : [];

        return $.set(next).run(...focus);
      },
      Opened: ($, { page, projectId }) => {
        const current = namedProject($.props.route);
        const chosen = projectId ?? current;

        const next = $.evolve({
          ...closed,
          page,
          target: needsProject(page) ? chosen : null,
          managing: page._tag === "Browse" ? false : $.model.managing,
        });

        return chosen !== null && chosen !== current
          ? next.run(openProject(chosen))
          : focusesItself(page)
            ? next
            : next.run(focusProject);
      },
      Cancelled: ($) => {
        const next = $.evolve(closed);

        return $.props.route._tag === "Project" ? next.run(focusProject) : next;
      },
      CreatingSeveral: ($) => $.evolve({ edit: Edit.Saving() }),
      RefusedSeveral: ($) => $.evolve({ edit: Edit.Idle() }),
      CreatedSeveral: ($) => $.evolve({ ...closed, edit: Edit.Saved() }).run(focusHeading),
      ToggledManagement: ($) =>
        $.evolve({ ...closed, managing: !$.model.managing }).run(focusProject),
      ChangedFeedback: ($, { edit }) =>
        acceptsFeedback($.model, edit) ? $.evolve({ edit }) : $.model,
      Submitted: ($, { submission }) => {
        const { owner } = $.props;
        const { page, target, edit } = $.model;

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
            const next = target && nextLink(target, submission.keys);

            return next
              ? $.evolve({ ...closed, pending: submission, edit: Edit.Saving() }).run(
                  Save.make({ owner, ...next }),
                )
              : $.model;
          }

          case "Details": {
            const { name } = submission;
            const command = projectChange(page, target, name);

            if (command) {
              const appearance = appearanceChange(page, submission, command.projectId);

              return $.evolve({ pending: submission, edit: Edit.Saving() }).run(
                Save.make({ owner, command, ...(appearance && { appearance }) }),
              );
            }

            const created = page._tag === "Create" ? page.created : undefined;
            const id = created?.receipt.projectId ?? target;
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
        const { route } = $.props;
        const { edit, page, target } = $.model;

        if (!snapshot) {
          return $.model;
        }

        const progress =
          edit._tag === "Waiting"
            ? snapshot.directory.revision < (edit.directoryRevision ?? 0)
              ? edit
              : saved(snapshot, edit.receipt)
            : edit._tag === "Arranged" && snapshot.directory.revision >= edit.revision
              ? Edit.Saved()
              : edit;

        if (page._tag === "Create" && edit._tag === "Waiting" && progress._tag === "Saved") {
          const { projectId } = edit.receipt;

          return $.evolve({
            ...closed,
            target: projectId,
            edit: progress,
            managing: false,
          }).run(openProject(projectId));
        }

        const named = namedProject(route);
        const edited = target ?? (edit._tag === "Waiting" ? edit.receipt.projectId : null);

        const removed = [named, edited].some(
          (projectId) => projectId !== null && !hasProject(snapshot, projectId),
        );

        if (removed && page._tag !== "Create" && edit._tag !== "Saving") {
          return deletedHere($.model, route)
            ? $.evolve(afterRemoval).run(leaveProject($.model.overview))
            : $.evolve(afterRemoval);
        }

        return $.evolve({ edit: progress });
      },
      FailedDirectory: ($, { error, receipt }) => {
        const { route } = $.props;
        const { page } = $.model;

        if (error._tag === "Denied") {
          return {
            ...initial,
            overview: $.model.overview,
            edit: Edit.Denied({
              saved: receipt ? (page._tag === "Create" ? "Created" : "Renamed") : null,
            }),
          };
        }

        return showsElsewhere($.model, namedProject(route))
          ? $.evolve({
              ...closed,
              visit: $.model.visit + 1,
              edit: Edit.Problem({ text: forgottenEdit }),
            }).run(focusStatus)
          : $.evolve(directoryFailure($.model, error, receipt)).run(focusStatus);
      },
      SavedDirectory: ($, { revision, receipt }) => {
        const creating = $.model.page._tag === "Create";
        const current = snapshotOf($.queries.projects);
        const visit = $.model.visit + 1;

        if (
          receipt &&
          (!current ||
            current.directory.revision < revision ||
            saved(current, receipt)._tag === "Waiting")
        ) {
          return $.evolve({
            ...closed,
            visit,
            page: creating ? $.model.page : Page.Browse(),
            edit: Edit.Waiting({ receipt, directoryRevision: revision }),
          }).run(creating ? focusStatus : focusProject);
        }

        const created = creating && receipt ? receipt.projectId : null;

        return $.evolve({
          ...closed,
          visit,
          target: created,
          edit:
            current && current.directory.revision >= revision
              ? Edit.Saved()
              : Edit.Arranged({ revision }),
        }).run(created === null ? focusPage($.props.route) : openProject(created));
      },
      Committed: ($, { receipt }) => {
        const { route } = $.props;
        const { page, pending } = $.model;
        const creating = page._tag === "Create";
        const snapshot = snapshotOf($.queries.projects);

        if (!creating && snapshot && !hasProject(snapshot, receipt.projectId)) {
          return $.evolve(afterRemoval).run(leaveRemoved($.model, route));
        }

        if (receipt.status === "Unchanged" && pending?._tag !== "Links") {
          return $.evolve({
            ...(showsElsewhere($.model, namedProject(route)) && closed),
            edit: Edit.Unchanged(),
          }).run(focusStatus);
        }

        const edit = saved(snapshot, receipt);

        if (page._tag === "Delete" || (creating && edit._tag === "Waiting")) {
          return $.evolve({ edit, managing: false }).run(focusStatus);
        }

        return $.evolve({
          ...closed,
          target: creating ? receipt.projectId : null,
          edit,
          managing: !creating && $.model.managing,
        }).run(creating ? openProject(receipt.projectId) : focusProject);
      },
      Failed: ($, { _tag, error, ...write }) => {
        const { route } = $.props;
        const { command } = write;
        const snapshot = snapshotOf($.queries.projects);
        const edit = rejection(write, error);

        if (edit._tag === "Denied") {
          return { ...initial, overview: $.model.overview, edit };
        }

        if (
          $.model.page._tag !== "Create" &&
          snapshot &&
          !hasProject(snapshot, command.projectId)
        ) {
          return $.evolve(afterRemoval).run(leaveRemoved($.model, route));
        }

        if (changedElsewhere($.model, command, namedProject(route))) {
          return $.evolve({ ...closed, edit: Edit.Problem({ text: forgottenEdit }) }).run(
            focusStatus,
          );
        }

        if (
          $.model.pending?._tag === "Links" &&
          (edit._tag === "Conflict" || edit._tag === "Invalid")
        ) {
          return $.evolve({ ...closed, edit: Edit.PartialLinks() }).run(focusStatus);
        }

        return $.evolve({ edit }).run(focusStatus);
      },
    },
    head: ({ props, queries }) => {
      const projectId = namedProject(props.route);

      const project = snapshotOf(queries.projects)?.projects.find(
        (item) => item.projectId === projectId,
      );

      return project === undefined ? [] : [Head.title(project.name + " · FleetFrog")];
    },
    view: (h, model) => {
      const projectId = namedProject(h.props.route);

      return projectView(
        h,
        showsElsewhere(model, projectId) ? { ...model, page: Page.Browse() } : model,
        { projectId, result: h.queries.projects },
        {
          overview: h.children.overview(),
          sidebar: h.children.sidebar(),
          sessions: h.children.sessions(),
          links: h.children.links(),
          usage: h.children.usage(),
          editor:
            h.children.details() ??
            h.children.several() ??
            h.children.reference() ??
            h.children.repository() ??
            h.children.picker(),
        },
      );
    },
  })
  .pipe(
    Component.provide([LiveProjects.layer, Save.layer, Arrange.layer]),
    Component.provide(({ owner }: { owner: string; route: ProjectsRoute }) =>
      projectGroupCommands(owner),
    ),
  );
