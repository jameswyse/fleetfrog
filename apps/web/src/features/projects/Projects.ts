import { Equal, Predicate, Schema } from "effect";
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
  isEditorPage,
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
import { focusEditor, focusProject, focusTab, showProject } from "./projectPanel.ts";
import {
  hasProject,
  leaveProject,
  namedProject,
  namesItem,
  openProject,
  overviewRoute,
  ProjectsRoute,
  sameTab,
} from "./projectSelection.ts";
import { projectTabNames } from "./projectTabs.ts";
import { focusHeading, focusStatus, projectView } from "./projectView.ts";

import type { ProjectCommand, ProjectSnapshot } from "@fleetfrog/protocol/projects";

function startedInSidebar({ page, target, pending }: Model, route: ProjectsRoute) {
  const moved = pending?._tag === "Directory" && pending.change._tag === "SetAppearance";

  return moved || (opensDialog(page) && target !== null && target !== namedProject(route));
}

const forgottenEdit =
  "Your last change may not have saved. Open the project you were editing to check it.";

function snapshotOf(result: AsyncResult.AsyncResult<Snapshot | null, unknown>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function needsProject(page: Page) {
  return page._tag === "Details" || page._tag === "Delete" || isEditorPage(page);
}

function focusesItself(page: Page) {
  return opensDialog(page) || page._tag === "Repository";
}

function changedElsewhere(
  { page, openedFrom }: Model,
  { projectId }: ProjectCommand,
  named: string | null,
) {
  return page._tag !== "Create" && (opensDialog(page) ? openedFrom : projectId) !== named;
}

function showsElsewhere({ page, target, openedFrom }: Model, named: string | null) {
  return target !== null && (opensDialog(page) ? openedFrom : target) !== named;
}

function focusPage(route: ProjectsRoute, page: Page = Page.Browse()) {
  return route._tag === "Projects" ? focusHeading : isEditorPage(page) ? focusEditor : focusProject;
}

const focusLeft = (page: Page) =>
  isEditorPage(page) ? [focusTab, showProject] : [page._tag === "Browse" ? focusTab : focusProject];

function isRemoved(
  { page }: Model,
  snapshot: ProjectSnapshot | null,
  projectIds: ReadonlyArray<string | null | undefined>,
) {
  return (
    page._tag !== "Create" &&
    snapshot !== null &&
    projectIds.some((id) => Predicate.isNotNullish(id) && !hasProject(snapshot, id))
  );
}

function deletedHere({ page, target }: Model, route: ProjectsRoute) {
  return page._tag === "Delete" && namedProject(route) === target;
}

function leaveRemoved(model: Model, route: ProjectsRoute) {
  return deletedHere(model, route)
    ? [leaveProject(model.overview)]
    : startedInSidebar(model, route)
      ? []
      : [focusPage(route)];
}

export const Projects = Html.component({
  name: "Projects",
  props: Schema.Struct({ owner: Schema.String, route: ProjectsRoute }),
  model: Model,
  message: Message,
  queries: {
    projects: {
      query: LiveProjects,
      args: ({ model, props }) =>
        model.edit._tag === "Denied" ? undefined : { owner: props.owner },
      onChange: () => Message.Received(),
    },
  },

  children: ({ model, props, queries }) =>
    projectChildren(model, props, snapshotOf(queries.projects)),
})
  .make({
    init: ($) =>
      $.set({
        ...closed,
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
        const switched = !moved && !sameTab(route, previous);

        const unconfirmedElsewhere =
          model.edit._tag === "Retryable" &&
          changedElsewhere(model, model.edit.write.command, named);

        const next = {
          ...model,
          overview: overviewRoute(model, previous),
          ...(unconfirmedElsewhere && { ...closed, edit: Edit.Problem({ text: forgottenEdit }) }),
          ...((moved
            ? opensDialog(model.page) || model.target !== named
            : switched && model.page._tag !== "Browse") &&
            !locked(model) &&
            model.edit._tag !== "Denied" &&
            closed),
        };

        const focus =
          moved && (!focusesItself(next.page) || showsElsewhere(next, named))
            ? [focusPage(route, next.page)]
            : switched && !namesItem(route) && next.page._tag === "Browse"
              ? [focusTab]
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
          openedFrom: current,
        });

        if (opensDialog(page)) {
          return next;
        }

        return chosen !== null && chosen !== current
          ? next.run(openProject(chosen))
          : focusesItself(page)
            ? next
            : next.run(focusPage($.props.route, page));
      },
      Cancelled: ($) => {
        const next = $.evolve(closed);

        return $.props.route._tag === "Project" && !opensDialog($.model.page)
          ? next.run(...focusLeft($.model.page))
          : next;
      },
      CreatingSeveral: ($) => $.evolve({ edit: Edit.Saving() }),
      RefusedSeveral: ($) => $.evolve({ edit: Edit.Idle() }),
      CreatedSeveral: ($) => $.evolve({ ...closed, edit: Edit.Saved() }).run(focusHeading),
      ChangedFeedback: ($, { edit }) => (acceptsFeedback($.model) ? $.evolve({ edit }) : $.model),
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

            const appearance = appearanceChange(page, submission);

            if (command) {
              return $.evolve({ pending: submission, edit: Edit.Saving() }).run(
                Save.make({ owner, command: appearance ? { ...command, appearance } : command }),
              );
            }

            const created = page._tag === "Create" ? page.created : undefined;
            const id = created?.receipt.projectId ?? target;

            const change = id &&
              appearance && { _tag: "SetAppearance" as const, projectId: id, ...appearance };

            return change
              ? $.evolve({
                  pending: submission,
                  edit: Edit.Saving(),
                }).run(
                  Arrange.make({ owner, change, ...(created && { receipt: created.receipt }) }),
                )
              : $.evolve(closed).run(
                  ...(startedInSidebar($.model, $.props.route) ? [] : [focusProject]),
                );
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
          }).run(openProject(projectId));
        }

        const named = namedProject(route);
        const edited = target ?? (edit._tag === "Waiting" ? edit.receipt.projectId : null);

        if (edit._tag !== "Saving" && isRemoved($.model, snapshot, [named, edited])) {
          return $.evolve(closed).run(...(opensDialog(page) ? leaveRemoved($.model, route) : []));
        }

        return $.evolve({ edit: progress });
      },
      FailedDirectory: ($, { error, receipt }) => {
        const { route } = $.props;
        const { page } = $.model;

        if (error._tag === "Denied") {
          return {
            ...closed,
            overview: $.model.overview,
            edit: Edit.Denied({
              saved: receipt ? (page._tag === "Create" ? "Created" : "Renamed") : null,
            }),
          };
        }

        if (isRemoved($.model, snapshotOf($.queries.projects), [$.model.target])) {
          return $.evolve(closed).run(...leaveRemoved($.model, route));
        }

        return showsElsewhere($.model, namedProject(route))
          ? $.evolve({
              ...closed,
              edit: Edit.Problem({ text: forgottenEdit }),
            }).run(focusStatus)
          : $.evolve(directoryFailure($.model, error, receipt)).run(focusStatus);
      },
      SavedDirectory: ($, { revision, receipt }) => {
        const { route } = $.props;
        const creating = $.model.page._tag === "Create";
        const inSidebar = startedInSidebar($.model, route);
        const current = snapshotOf($.queries.projects);

        if (isRemoved($.model, current, [receipt?.projectId])) {
          return $.evolve(closed).run(...leaveRemoved($.model, route));
        }

        if (
          receipt &&
          (!current ||
            current.directory.revision < revision ||
            saved(current, receipt)._tag === "Waiting")
        ) {
          return $.evolve({
            ...closed,
            page: creating ? $.model.page : Page.Browse(),
            edit: Edit.Waiting({ receipt, directoryRevision: revision }),
          }).run(...(inSidebar ? [] : [creating ? focusStatus : focusProject]));
        }

        const created = creating && receipt ? receipt.projectId : null;

        const arranged = $.evolve({
          ...closed,
          target: created,
          edit:
            current && current.directory.revision >= revision
              ? Edit.Saved()
              : Edit.Arranged({ revision }),
        });

        if (inSidebar) {
          return arranged;
        }

        return arranged.run(created === null ? focusPage(route) : openProject(created));
      },
      Committed: ($, { receipt }) => {
        const { route } = $.props;
        const { page, pending } = $.model;
        const creating = page._tag === "Create";
        const snapshot = snapshotOf($.queries.projects);

        if (isRemoved($.model, snapshot, [receipt.projectId])) {
          return $.evolve(closed).run(...leaveRemoved($.model, route));
        }

        if (receipt.status === "Unchanged" && pending?._tag !== "Links") {
          return $.evolve({
            ...(showsElsewhere($.model, namedProject(route)) && closed),
            edit: Edit.Unchanged(),
          }).run(focusStatus);
        }

        const edit = saved(snapshot, receipt);

        if (page._tag === "Delete" || (creating && edit._tag === "Waiting")) {
          return $.evolve({ edit }).run(focusStatus);
        }

        return $.evolve({
          ...closed,
          target: creating ? receipt.projectId : null,
          edit,
        }).run(
          ...(creating
            ? [openProject(receipt.projectId)]
            : startedInSidebar($.model, route)
              ? []
              : focusLeft(page)),
        );
      },
      Failed: ($, { _tag, error, ...write }) => {
        const { route } = $.props;
        const { command } = write;
        const snapshot = snapshotOf($.queries.projects);
        const edit = rejection(write, error);

        if (edit._tag === "Denied") {
          return { ...closed, overview: $.model.overview, edit };
        }

        if (isRemoved($.model, snapshot, [command.projectId])) {
          return $.evolve(closed).run(...leaveRemoved($.model, route));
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

      const tab = props.route._tag === "Project" ? props.route.search.tab : undefined;

      return project === undefined
        ? []
        : [
            Head.title(
              [tab && projectTabNames[tab], project.name, "FleetFrog"].filter(Boolean).join(" · "),
            ),
          ];
    },
    view: (h, model) => {
      const projectId = namedProject(h.props.route);

      return projectView(
        h,
        showsElsewhere(model, projectId) ? { ...model, page: Page.Browse() } : model,
        { owner: h.props.owner, route: h.props.route, result: h.queries.projects },
        {
          overview: h.children.overview(),
          sidebar: h.children.sidebar(),
          resources: h.children.resources(),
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
