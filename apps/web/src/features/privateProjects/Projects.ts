import { Effect, Schedule, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import {
  ProjectCommand,
  ProjectError,
  ProjectReceipt,
  ProjectSnapshot,
  projectClient,
} from "@fleetfrog/protocol/projects";

import type { Project, ProjectCopy, ProjectLink } from "@fleetfrog/protocol/projects";

const Edit = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  Unknown: { command: ProjectCommand },
  Waiting: { receipt: ProjectReceipt },
  Saved: {},
  Unchanged: {},
  Conflict: {},
  Invalid: {},
  Denied: {},
});

const Model = Schema.Struct({
  projectId: Schema.NullOr(Schema.String),
  name: Schema.String,
  key: Schema.String,
  purpose: Schema.String,
  correcting: Schema.NullOr(
    Schema.Struct({ linkId: Schema.String, revision: ProjectReceipt.fields.revision }),
  ),
  edit: Edit,
  slower: Schema.Boolean,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  Received: {},
  ToggledRefresh: {},
  Selected: { projectId: Schema.String },
  Named: { name: Schema.String },
  Picked: { key: Schema.String },
  Described: { purpose: Schema.String },
  Correct: { linkId: Schema.String },
  Cancel: {},
  Submit: { command: ProjectCommand },
  Committed: { receipt: ProjectReceipt, created: Schema.Boolean },
  Failed: { command: ProjectCommand, error: ProjectError },
});
type Message = typeof Message.Type;

class LiveProjects extends Query.StreamService<LiveProjects>()("Projects/watch", {
  args: { owner: Schema.String, slower: Schema.Boolean },
  success: Schema.NullOr(ProjectSnapshot),
  error: ProjectError,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ owner, slower }) =>
    projectClient({ owner })
      .watch(slower ? "1 minute" : "2 seconds")
      .pipe(
        Stream.catchIf(
          (error) => error.reason === "Unavailable",
          () => Stream.succeed(null),
        ),
        Stream.repeat(Schedule.spaced("3 seconds")),
      ),
  );
}

const save = Command.make(
  "Projects/save",
  { args: { owner: Schema.String, command: ProjectCommand } },
  ({ owner, command }) =>
    projectClient({ owner })
      .execute(command)
      .pipe(
        Effect.match({
          onSuccess: (receipt) =>
            Message.Committed({ receipt, created: command._tag === "Create" }),
          onFailure: (error) => Message.Failed({ command, error }),
        }),
      ),
);

const emptyLink = { key: "", purpose: "", correcting: null };

const initial: Model = {
  ...emptyLink,
  projectId: null,
  slower: false,
  name: "",
  edit: Edit.Idle(),
};

function snapshotOf(result: AsyncResult.AsyncResult<ProjectSnapshot | null, ProjectError>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function saved(snapshot: ProjectSnapshot | null, receipt: ProjectReceipt) {
  if (receipt.status === "Unchanged") {
    return Edit.Unchanged();
  }

  return snapshot?.projects.some(
    (p) => p.projectId === receipt.projectId && p.revision >= receipt.revision,
  )
    ? Edit.Saved()
    : Edit.Waiting({ receipt });
}

function locked(model: Model) {
  return (
    model.edit._tag === "Saving" || model.edit._tag === "Waiting" || model.edit._tag === "Unknown"
  );
}

const heading = Html.ref("Projects", "h1");
const repository = Html.ref("Repository", "select");
const focusRepository = HtmlCommand.focus(repository, () => Component.noop);

const input =
  "mt-1 block min-h-9 w-full rounded-md border border-ink-muted bg-surface px-2.5 text-base sm:text-sm";

const primary =
  "min-h-9 rounded-md bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover aria-disabled:opacity-60";

const action =
  "min-h-9 rounded-md px-2.5 font-medium text-accent-text hover:bg-accent-soft disabled:opacity-60";

const observed = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });

function copyRow(h: Html.H<Message>, copy: ProjectCopy) {
  return h.li
    .class("grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-4")
    .children(
      h.div.children(
        h.p.class("font-medium").children(copy.machine),
        h.p
          .class(copy.online ? "text-clean" : "text-ink-muted")
          .children(copy.online ? "Online" : "Offline"),
      ),
      h.div
        .class("space-y-1")
        .children(
          h.p.class("font-mono text-[13px]").children(copy.path),
          copy.archived && h.p.children("Archived"),
          copy.worktree !== null && h.p.children("Main worktree ", h.code.children(copy.worktree)),
          copy.branch !== null && h.p.children("Branch ", h.code.children(copy.branch)),
          h.p
            .class("text-xs text-ink-muted tabular-nums")
            .children(
              "Observed ",
              h.time
                .attr("datetime", copy.observedAt)
                .children(observed.format(new Date(copy.observedAt))),
            ),
        ),
    );
}

function linkedRepository(h: Html.H<Message>, model: Model, link: ProjectLink) {
  return h.section
    .key(link.linkId)
    .class("rounded-xl border border-line bg-surface px-5 py-2")
    .children(
      h.div
        .class("flex flex-wrap items-center justify-between gap-2 border-b border-line py-2")
        .children(
          h.div
            .class("min-w-0")
            .children(
              h.h3.class("font-semibold").children(link.key),
              link.purpose && h.p.class("mt-1 text-ink-muted").children(link.purpose),
            ),
          h.button
            .class(action)
            .attr("aria-label", `Edit link for ${link.key}`)
            .disabled(locked(model))
            .on("click", Message.Correct({ linkId: link.linkId }))
            .children("Edit link"),
        ),
      link.copies.length === 0
        ? h.p
            .class("py-3 text-ink-muted")
            .children("No known copies. The repository is still linked.")
        : h.ul.class("divide-y divide-line").children(link.copies.map((copy) => copyRow(h, copy))),
    );
}

function linkForm(h: Html.H<Message>, model: Model, project: Project, snapshot: ProjectSnapshot) {
  const { correcting, key, purpose } = model;

  const available = snapshot.repositories.filter(
    (repo) =>
      !project.links.some((link) => link.key === repo.key && link.linkId !== correcting?.linkId),
  );

  if (correcting === null && available.length === 0) {
    return h.p
      .class("text-ink-muted")
      .children(
        snapshot.repositories.length === 0
          ? "No repositories in inventory. Scan a machine to find repositories."
          : "All repositories in inventory are linked.",
      );
  }

  const original = project.links.find((link) => link.linkId === correcting?.linkId);

  if (original !== undefined && !available.some((repo) => repo.key === original.key)) {
    available.push({
      key: original.key,
      label: original.copies.length === 0 ? "No known copies" : "Archived",
    });
  }

  const blocked = locked(model);

  return h.form
    .class("flex flex-wrap items-end gap-3")
    .on("submit", () => {
      const common = {
        commandId: SecureRandom.uuidV4Unsafe(),
        projectId: project.projectId,
        key,
        purpose: purpose.trim(),
      };

      return Message.Submit({
        command:
          correcting === null
            ? { ...common, _tag: "Link", linkId: SecureRandom.uuidV4Unsafe() }
            : { ...common, _tag: "Correct", ...correcting },
      });
    })
    .children(
      h.label.class("min-w-0 grow basis-56").children(
        "Repository",
        h.select
          .class(input)
          .ref(repository)
          .attrs({ name: "repository", required: "" })
          .disabled(blocked)
          .value(key)
          .on("change", ({ value }) => Message.Picked({ key: value }))
          .children(
            h.option.attr("value", "").children("Choose from inventory"),
            available.map((repo) =>
              h.option
                .key(repo.key)
                .attr("value", repo.key)
                .children(`${repo.label} · ${repo.key}`),
            ),
          ),
      ),
      h.label.class("min-w-0 grow basis-40").children(
        "Purpose (optional)",
        h.input
          .class(input)
          .attrs({ name: "purpose", maxlength: "100" })
          .disabled(blocked)
          .value(purpose)
          .on("input", ({ value }) => Message.Described({ purpose: value })),
      ),
      h.button
        .class(primary)
        .attrs({ type: "submit", "aria-disabled": blocked ? "true" : "false" })
        .children(correcting === null ? "Link repository" : "Save link"),
      correcting !== null &&
        h.button
          .class(action)
          .attr("type", "button")
          .disabled(blocked)
          .on("click", Message.Cancel())
          .children("Cancel"),
    );
}

function projectDetails(
  h: Html.H<Message>,
  model: Model,
  project: Project,
  snapshot: ProjectSnapshot,
) {
  return h.section.class("space-y-4").children(
    h.div.class("space-y-4 rounded-xl border border-line bg-surface p-5").children(
      h.div.class("flex flex-wrap items-start justify-between gap-3").children(
        h.div
          .class("min-w-0")
          .children(
            h.h2.class("text-base font-semibold").children(project.name),
            h.p.class("mt-1 font-mono text-xs text-ink-muted").children(project.projectId),
          ),
        snapshot.projects.length > 1 &&
          h.select
            .class("min-h-9 max-w-full rounded-md border border-ink-muted bg-surface px-2")
            .attr("aria-label", "Switch project")
            .disabled(locked(model))
            .value(project.projectId)
            .on("change", ({ value }) => Message.Selected({ projectId: value }))
            .children(
              snapshot.projects.map((item) =>
                h.option
                  .key(item.projectId)
                  .attr("value", item.projectId)
                  .children(`${item.name} · ${item.projectId.slice(0, 8)}`),
              ),
            ),
      ),
      linkForm(h, model, project, snapshot),
    ),
    project.links.length === 0
      ? h.p.class("px-1 text-ink-muted").children("No repositories linked yet.")
      : project.links.map((link) => linkedRepository(h, model, link)),
  );
}

function view(
  h: Html.H<Message>,
  model: Model,
  result: AsyncResult.AsyncResult<ProjectSnapshot | null, ProjectError>,
) {
  const { edit } = model;
  const denied = edit._tag === "Denied" || AsyncResult.isFailure(result);
  const snapshot = denied ? null : snapshotOf(result);
  const project = snapshot?.projects.find((p) => p.projectId === model.projectId);
  const blocked = locked(model);

  return h.div.class("text-sm wrap-anywhere").children(
    h.div.class("flex min-h-14 items-center border-b border-line px-4 py-2 sm:px-8").children(
      h.h1
        .class("text-base font-semibold")
        .attr("tabindex", "-1")
        .ref(heading)
        .children("Projects"),
      snapshot !== null &&
        h.button
          .class(action + " ml-auto")
          .on("click", Message.ToggledRefresh())
          .children(model.slower ? "Refresh every 2 seconds" : "Refresh every minute"),
    ),
    h.div.class("mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8").children(
      snapshot !== null &&
        h.form
          .class("flex flex-wrap items-end gap-3")
          .on("submit", () =>
            Message.Submit({
              command: {
                _tag: "Create",
                commandId: SecureRandom.uuidV4Unsafe(),
                projectId: SecureRandom.uuidV4Unsafe(),
                name: model.name.trim(),
              },
            }),
          )
          .children(
            h.label.class("min-w-0 grow basis-52").children(
              "Project name",
              h.input
                .class(input)
                .attrs({
                  name: "name",
                  required: "",
                  maxlength: "100",
                  pattern: ".*\\S.*",
                  title: "Include at least one character that isn't a space.",
                })
                .value(model.name)
                .disabled(blocked)
                .on("input", ({ value }) => Message.Named({ name: value })),
            ),
            h.button
              .class(primary)
              .attrs({ type: "submit", "aria-disabled": blocked ? "true" : "false" })
              .children("Create project"),
          ),
      h.div
        .attr("role", "status")
        .class("space-y-1 empty:sr-only")
        .children(
          denied &&
            "You don't have access to these projects. Sign in again. If you lost a reply, check whether your change was saved before trying again.",
          !denied &&
            snapshot === null &&
            (AsyncResult.isInitial(result)
              ? "Loading projects…"
              : "Can't reach the hub. Reconnecting…"),
          !denied &&
            Edit.match(edit, {
              Denied: () => null,
              Idle: () => null,
              Saving: () => "Saving changes…",
              Unknown: () =>
                "The hub didn't confirm the change. Retry before leaving this page to check whether it was saved.",
              Waiting: () => "Changes saved. Waiting for the project list to catch up…",
              Unchanged: () =>
                "No changes made. Check the existing project or link before editing.",
              Saved: () => h.p.class("text-clean").children("Changes saved."),
              Conflict: () =>
                "Someone changed this project. Check the latest details before editing it again.",
              Invalid: () =>
                "The hub refused the change. Check the name, repository and purpose and try again.",
            }),
        ),
      edit._tag === "Unknown" &&
        snapshot !== null &&
        h.button
          .class(action)
          .on("click", Message.Submit({ command: edit.command }))
          .children("Retry"),
      snapshot?.projects.length === 0 &&
        h.p
          .class("text-ink-muted")
          .children("No projects yet. Create one to link repositories from your inventory."),
      snapshot !== null && project !== undefined && projectDetails(h, model, project, snapshot),
    ),
  );
}

export const Projects = Html.component({
  name: "Projects",
  props: Schema.Struct({ owner: Schema.String }),
  model: Model,
  message: Message,
  restore: false,
  queries: {
    projects: {
      query: LiveProjects,
      args: ({ model, props }) =>
        model.edit._tag === "Denied"
          ? undefined
          : { owner: props.owner, slower: model.slower && model.edit._tag !== "Waiting" },
      onChange: () => Message.Received(),
    },
  },
})
  .make({
    init: ($) => $.set(initial).run(HtmlCommand.focus(heading, () => Component.noop)),
    update: {
      ToggledRefresh: ($) => $.evolve({ slower: !$.model.slower }),
      Received: ($) => {
        const snapshot = snapshotOf($.queries.projects);
        const { projectId, edit } = $.model;

        return $.evolve({
          projectId: projectId ?? snapshot?.projects[0]?.projectId ?? null,
          edit: edit._tag === "Waiting" ? saved(snapshot, edit.receipt) : edit,
        });
      },
      Selected: ($, { projectId }) => $.evolve({ projectId, ...emptyLink, edit: Edit.Idle() }),
      Named: ($, { name }) => $.evolve({ name }),
      Picked: ($, { key }) => $.evolve({ key }),
      Described: ($, { purpose }) => $.evolve({ purpose }),
      Correct: ($, { linkId }) => {
        const project = snapshotOf($.queries.projects)?.projects.find(
          (p) => p.projectId === $.model.projectId,
        );

        const link = project?.links.find((item) => item.linkId === linkId);

        if (link === undefined || locked($.model)) {
          return $.model;
        }

        return $.evolve({
          key: link.key,
          purpose: link.purpose,
          correcting: { linkId, revision: link.revision },
          edit: Edit.Idle(),
        }).run(focusRepository);
      },
      Cancel: ($) => $.evolve({ ...emptyLink, edit: Edit.Idle() }).run(focusRepository),
      Submit: ($, { command }) => {
        const { edit } = $.model;

        if (
          snapshotOf($.queries.projects) === null ||
          (locked($.model) &&
            !(edit._tag === "Unknown" && command.commandId === edit.command.commandId))
        ) {
          return $.model;
        }

        return $.evolve({ edit: Edit.Saving() }).run(save.make({ owner: $.props.owner, command }));
      },
      Committed: ($, { receipt, created }) =>
        $.evolve({
          ...emptyLink,
          name: created ? "" : $.model.name,
          projectId: receipt.projectId,
          edit: saved(snapshotOf($.queries.projects), receipt),
        }),
      Failed: ($, { command, error }) => {
        switch (error.reason) {
          case "Unavailable":
            return $.evolve({ edit: Edit.Unknown({ command }) });
          case "Denied":
            return { ...initial, edit: Edit.Denied() };
          case "Conflict":
            return $.evolve({ ...emptyLink, edit: Edit.Conflict() });
          case "Invalid":
            return $.evolve({ edit: Edit.Invalid() });

          default: {
            const _exhaustive: never = error.reason;

            return _exhaustive;
          }
        }
      },
    },
    view: (h, model) => view(h, model, h.queries.projects),
  })
  .pipe(Component.provide(LiveProjects.layer));
