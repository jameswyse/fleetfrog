import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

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
  type ShownModel,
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
import {
  hasProject,
  namedProject,
  openProject,
  openSessions,
  ProjectsRoute,
  sessionsProject,
  shownProject,
} from "./projectSelection.ts";
import { focusHeading, focusStatus, projectView } from "./projectView.ts";

import type { ProjectCommand } from "@fleetfrog/protocol/projects";

const initial: Model = {
  ...closed,
  returning: false,
  visit: 0,
  managing: false,
  reveal: null,
};

const forgottenEdit =
  "Your last change may not have saved. Open the project you were editing to check it.";

function snapshotOf(result: AsyncResult.AsyncResult<Snapshot | null, unknown>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function listPage(route: ProjectsRoute) {
  return route._tag === "Groups" ? Page.Groups() : Page.Browse();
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
  return page._tag === "Details" || page._tag === "Repository";
}

function unconfirmed({ edit }: Pick<Model, "edit">) {
  return edit._tag === "Saving" || edit._tag === "Retryable";
}

function changedElsewhere({ page }: Model, command: ProjectCommand, projectId: string | null) {
  return page._tag !== "Create" && command.projectId !== projectId;
}

function showsElsewhere({ target }: Model, projectId: string | null) {
  return target !== null && target !== projectId;
}

function shownModel(model: Model, projectId: string | null): ShownModel {
  return {
    ...model,
    projectId,
    page: showsElsewhere(model, projectId) ? Page.Browse() : model.page,
  };
}

function nameShownProject(
  route: ProjectsRoute,
  snapshot: Snapshot | null,
  model: Pick<Model, "page" | "edit">,
) {
  const projectId = shownProject(route, snapshot);

  return snapshot === null ||
    projectId === namedProject(route) ||
    sessionsProject(route) !== null ||
    model.page._tag === "Create" ||
    unconfirmed(model)
    ? []
    : openProject(route, projectId, "replace");
}

function afterRemoval(model: Model) {
  return { ...closed, managing: false, returning: false, reveal: revealProject(model) };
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
        sessionsProject(props.route) !== null || model.edit._tag === "Denied"
          ? undefined
          : {
              owner: props.owner,
              visit: model.visit,
            },
      onChange: () => Message.Received(),
    },
  },

  children: ({ model, props, queries }) => {
    const snapshot = snapshotOf(queries.projects);

    return projectChildren({ ...model, projectId: shownProject(props.route, snapshot) }, snapshot);
  },
})
  .make({
    init: ($) => $.set({ ...initial, page: listPage($.props.route) }).run(focusHeading),
    onPropsChange: ({ route }, previous) =>
      Equal.equals(route, previous.route)
        ? undefined
        : Message.ChangedRoute({ previous: previous.route }),
    update: {
      ChangedRoute: ($, { previous }) => {
        const { route } = $.props;
        const { model } = $;
        const named = namedProject(route);
        const before = namedProject(previous);
        const moved = named !== before;
        const returned = sessionsProject(previous) !== null && sessionsProject(route) === null;

        const unconfirmedElsewhere =
          model.edit._tag === "Retryable" &&
          changedElsewhere(model, model.edit.write.command, named);

        const next = {
          ...model,
          ...(moved && { managing: false }),
          ...(unconfirmedElsewhere && { ...closed, edit: Edit.Problem({ text: forgottenEdit }) }),
          ...(moved &&
            model.target !== named &&
            !locked(model) &&
            model.edit._tag !== "Denied" &&
            closed),
          ...(returned && { returning: true, visit: model.visit + 1 }),
        };

        const focus = returned
          ? [focusHeading]
          : moved &&
              named !== null &&
              (before !== null || next.target === named) &&
              sessionsProject(route) === null &&
              !focusesItself(next.page)
            ? [focusProject]
            : [];

        return $.set(next).run(
          ...focus,
          ...nameShownProject(route, snapshotOf($.queries.projects), next),
        );
      },
      OpenedHistory: ($) => {
        const { route } = $.props;
        const projectId = shownProject(route, snapshotOf($.queries.projects));

        return route._tag === "Projects" && projectId !== null
          ? $.run(openSessions(route, projectId))
          : $.model;
      },
      ClosedHistory: ($) =>
        $.run(...openProject($.props.route, namedProject($.props.route), "push")),

      Opened: ($, { page, projectId }) => {
        const { route } = $.props;
        const current = shownProject(route, snapshotOf($.queries.projects));
        const chosen = projectId ?? current;

        const next = $.evolve({
          ...closed,
          page,
          target: needsProject(page) ? chosen : null,
          managing: page._tag === "Browse" ? false : $.model.managing,
        });

        return chosen !== current
          ? next.run(...openProject(route, chosen, "push"))
          : focusesItself(page)
            ? next
            : next.run(focusProject);
      },
      Cancelled: ($) => {
        const { route } = $.props;
        const snapshot = snapshotOf($.queries.projects);

        return $.evolve({ ...closed, page: listPage(route) }).run(
          snapshot ? focusProject : focusStatus,
          ...nameShownProject(route, snapshot, closed),
        );
      },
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
          return $.evolve({ returning: false });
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
            returning: false,
          }).run(...openProject(route, projectId, "push"));
        }

        const named = namedProject(route);
        const edited = target ?? (edit._tag === "Waiting" ? edit.receipt.projectId : null);

        const removed = [named, edited].some(
          (projectId) => projectId !== null && !hasProject(snapshot, projectId),
        );

        if (removed && page._tag !== "Create" && !unconfirmed($.model)) {
          return $.evolve(afterRemoval($.model)).run(
            ...(named !== null && !hasProject(snapshot, named) ? [focusProject] : []),
            ...nameShownProject(route, snapshot, closed),
          );
        }

        const next = { edit: progress, page };

        return $.evolve({ returning: false, edit: progress }).run(
          ...nameShownProject(route, snapshot, next),
        );
      },
      FailedDirectory: ($, { error, receipt }) => {
        const { route } = $.props;
        const { page } = $.model;
        const shown = shownProject(route, snapshotOf($.queries.projects));

        if (error._tag === "Denied") {
          return {
            ...initial,
            edit: Edit.Denied({
              saved: receipt ? (page._tag === "Create" ? "Created" : "Renamed") : null,
            }),
          };
        }

        return showsElsewhere($.model, shown)
          ? $.evolve({
              ...closed,
              visit: $.model.visit + 1,
              edit: Edit.Problem({ text: forgottenEdit }),
            }).run(focusStatus)
          : $.evolve(directoryFailure($.model, error, receipt)).run(focusStatus);
      },
      SavedDirectory: ($, { revision, receipt }) => {
        const { route } = $.props;
        const creating = $.model.page._tag === "Create";
        const current = snapshotOf($.queries.projects);
        const visit = $.model.visit + 1;
        const reveal = revealProject($.model);

        if (
          receipt &&
          (!current ||
            current.directory.revision < revision ||
            saved(current, receipt)._tag === "Waiting")
        ) {
          return $.evolve({
            ...closed,
            visit,
            reveal,
            page: creating ? $.model.page : Page.Browse(),
            edit: Edit.Waiting({ receipt, directoryRevision: revision }),
          }).run(creating ? focusStatus : focusProject);
        }

        const created = creating && receipt ? receipt.projectId : null;

        return $.evolve({
          ...closed,
          visit,
          reveal,
          target: created,
          page: listPage(route),
          edit:
            current && current.directory.revision >= revision
              ? Edit.Saved()
              : Edit.Arranged({ revision }),
        }).run(...(created === null ? [focusProject] : openProject(route, created, "push")));
      },
      Committed: ($, { receipt }) => {
        const { route } = $.props;
        const { page, pending } = $.model;
        const creating = page._tag === "Create";
        const snapshot = snapshotOf($.queries.projects);

        if (!creating && snapshot && !hasProject(snapshot, receipt.projectId)) {
          return $.evolve(afterRemoval($.model)).run(
            focusProject,
            ...nameShownProject(route, snapshot, closed),
          );
        }

        if (receipt.status === "Unchanged" && pending?._tag !== "Links") {
          return $.evolve({
            ...(showsElsewhere($.model, shownProject(route, snapshot)) && closed),
            edit: Edit.Unchanged(),
          }).run(focusStatus);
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
          target: creating ? receipt.projectId : null,
          edit,
          reveal,
          managing: !creating && $.model.managing,
        }).run(...(creating ? openProject(route, receipt.projectId, "push") : [focusProject]));
      },
      Failed: ($, { _tag, error, ...write }) => {
        const { route } = $.props;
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
          !hasProject(snapshot, command.projectId)
        ) {
          return $.evolve(afterRemoval($.model)).run(
            focusProject,
            ...nameShownProject(route, snapshot, closed),
          );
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

        return $.evolve({ edit }).run(
          command._tag === "Delete" && edit._tag === "Conflict" ? focusProject : focusStatus,
        );
      },
    },
    view: (h, model) => {
      const { owner, route } = h.props;
      const project = sessionsProject(route);

      if (route._tag === "Groups" || project === null) {
        return projectView(
          h,
          shownModel(model, shownProject(route, snapshotOf(h.queries.projects))),
          model.returning ? AsyncResult.initial(true) : h.queries.projects,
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
        key: project,
        props: { owner, route },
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
