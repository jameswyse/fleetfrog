import { Effect, Schedule, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import {
  ProjectCommand,
  ProjectError,
  ProjectLocation,
  ProjectReceipt,
  ProjectSnapshot,
  ReferenceTarget,
  linkedFolders,
  locateProjects,
  projectClient,
  referencePatterns,
} from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { projectName, visibleSpaces } from "./projectLabels.ts";
import { Draft, Kind, draft, kinds, saveReference } from "./referenceDraft.ts";

import type {
  Project,
  ProjectCopy,
  ProjectLink,
  ProjectReference,
} from "@fleetfrog/protocol/projects";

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

const LocationInput = { machineId: Schema.String, path: Schema.String };

const Model = Schema.Struct({
  location: Schema.Struct(LocationInput),
  projectId: Schema.NullOr(Schema.String),
  screen: Schema.Literals(["Projects", "History", "Returning"]),
  visit: Schema.Int,
  name: Schema.String,
  key: Schema.String,
  purpose: Schema.String,
  correcting: Schema.NullOr(
    Schema.Struct({ linkId: Schema.String, revision: ProjectReceipt.fields.revision }),
  ),
  draft: Schema.NullOr(Draft),
  edit: Edit,
  slower: Schema.Boolean,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  Received: {},
  ToggledRefresh: {},
  Selected: { projectId: Schema.String },
  ChangedLocation: LocationInput,
  OpenedMatch: { projectId: Schema.String },
  OpenedHistory: {},
  ClosedHistory: {},
  Named: { name: Schema.String },
  Picked: { key: Schema.String },
  Described: { purpose: Schema.String },
  OpenedReference: { value: Draft },
  Drafted: { value: Draft },
  ClosedReference: {},
  Correct: { linkId: Schema.String },
  Cancel: {},
  Submit: { command: ProjectCommand },
  Committed: { receipt: ProjectReceipt, created: Schema.Boolean },
  Failed: { command: ProjectCommand, error: ProjectError },
});
type Message = typeof Message.Type;

class LiveProjects extends Query.StreamService<LiveProjects>()("Projects/watch", {
  args: { owner: Schema.String, slower: Schema.Boolean, visit: Schema.Int },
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
  draft: null,
  projectId: null,
  location: { machineId: "", path: "" },
  screen: "Projects",
  visit: 0,
  slower: false,
  name: "",
  edit: Edit.Idle(),
};

function snapshotOf(result: AsyncResult.AsyncResult<ProjectSnapshot | null, ProjectError>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function saved(snapshot: ProjectSnapshot | null, receipt: ProjectReceipt) {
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

const status = Html.ref("Project status", "div");
const focusStatus = HtmlCommand.focus(status, () => Component.noop);
const editorHeading = Html.ref("Edit reference", "h4");
const contextHeading = Html.ref("Project references", "h3");
const focusContext = HtmlCommand.focus(contextHeading, () => Component.noop);
const heading = Html.ref("Projects", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);
const projectHeading = Html.ref("Selected project", "h2");
const repository = Html.ref("Repository", "select");
const focusRepository = HtmlCommand.focus(repository, () => Component.noop);

const input =
  "mt-1 block min-h-9 w-full rounded-md border border-ink-muted bg-surface px-2.5 text-base sm:text-sm";

const primary =
  "min-h-9 rounded-md bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover aria-disabled:opacity-60";

const action =
  "min-h-9 rounded-md px-2.5 font-medium text-accent-text hover:bg-accent-soft disabled:opacity-60";

const lineBreak = /[\r\n]/u;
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
          h.p.class("font-mono text-[13px]").children(visibleSpaces(copy.path)),
          copy.archived && h.p.children("Archived"),
          copy.worktree !== null &&
            h.p.children("Main worktree ", h.code.children(visibleSpaces(copy.worktree))),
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
            .disabled(locked(model) || model.draft !== null)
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

function draftingLink({ correcting, key, purpose }: Model) {
  return correcting !== null || key !== "" || purpose !== "";
}

function linkForm(h: Html.H<Message>, model: Model, project: Project, snapshot: ProjectSnapshot) {
  const { correcting, key, purpose } = model;
  const drafting = draftingLink(model);

  const available = snapshot.repositories.filter(
    (repo) =>
      !project.links.some((link) => link.key === repo.key && link.linkId !== correcting?.linkId),
  );

  if (!drafting && available.length === 0) {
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

  const unavailable = key !== "" && !available.some((repo) => repo.key === key);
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
            unavailable && h.option.key(key).attr("value", key).children("Unavailable · ", key),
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
      drafting &&
        h.button
          .class(action)
          .attr("type", "button")
          .disabled(blocked)
          .on("click", Message.Cancel())
          .children("Cancel"),
      unavailable &&
        h.p
          .class("basis-full text-ink-muted")
          .children(
            h.code.children(key),
            " is no longer available. Choose another repository or cancel.",
          ),
    );
}

function machinePrompt(machines: ProjectSnapshot["machines"]) {
  return machines.length ? "Choose a machine" : "Pair a machine first";
}

function machineOptions(
  h: Html.H<Message>,
  machines: ProjectSnapshot["machines"],
  machineId: string,
) {
  return [
    h.option.attr("value", "").children(machinePrompt(machines)),
    machineId &&
      !machines.some((item) => item.machineId === machineId) &&
      h.option.attr("value", machineId).children(`Unavailable · ${machineId}`),
    ...machines.map((item) =>
      h.option
        .key(item.machineId)
        .attr("value", item.machineId)
        .children(`${item.label} · ${item.machineId}`),
    ),
  ];
}

function referenceForm(
  h: Html.H<Message>,
  value: Draft,
  project: Project,
  snapshot: ProjectSnapshot,
  blocked: boolean,
) {
  const update = (key: Exclude<keyof Draft, "kind" | "editing">, text: string) =>
    Message.Drafted({ value: { ...value, [key]: text } });

  const field = (
    key: Exclude<keyof Draft, "kind" | "editing">,
    label: string,
    options: Record<string, string> = {},
  ) => {
    const optional = key === "region" || key === "resource" || key === "environment";

    return h.label
      .key(key)
      .class("min-w-0")
      .children(
        label,
        optional && " (optional)",
        h.input
          .class(input)
          .attrs({
            name: key,
            maxlength: "100",
            ...(!optional && { required: "", pattern: ".*\\S.*" }),
            ...options,
          })
          .disabled(blocked)
          .value(value[key])
          .on("input", ({ value: text }) => update(key, text)),
        lineBreak.test(value[key]) &&
          h.span
            .class("mt-1 block text-ink-muted")
            .children("Saved value ", h.code.children(visibleSpaces(value[key]))),
      );
  };

  const numeric = {
    inputmode: "numeric",
    pattern: referencePatterns.numericId.source,
    title: "Enter a positive numeric ID without leading zeros.",
  };

  const { editing, kind, machineId } = value;

  return h.form
    .class("space-y-4 border-t border-line py-4")
    .on("submit", () => Message.Submit({ command: saveReference(project.projectId, value) }))
    .children(
      h.h4
        .class("font-medium")
        .attr("tabindex", "-1")
        .ref(editorHeading)
        .children(editing ? "Edit reference" : "New reference"),
      h.div.class("grid gap-3 sm:grid-cols-2").children(
        h.label.children(
          "Reference type",
          h.select
            .class(input)
            .disabled(blocked || editing !== null)
            .value(kind)
            .on("change", ({ value: selected }) =>
              Message.Drafted({
                value: { ...value, kind: Schema.is(Kind)(selected) ? selected : kind },
              }),
            )
            .children(
              Object.entries(kinds).map(([key, label]) =>
                h.option.attr("value", key).children(label),
              ),
            ),
        ),
        field("label", "Label"),
        kind === "Folder" &&
          h.label.class("min-w-0").children(
            "Machine",
            h.select
              .class(input)
              .attrs({ name: "machineId", required: "" })
              .disabled(blocked)
              .value(machineId)
              .on("change", ({ value: id }) => update("machineId", id))
              .children(machineOptions(h, snapshot.machines, machineId)),
          ),
        kind === "Folder" &&
          field("path", "Absolute folder path", {
            maxlength: "4096",
            placeholder: "/work/orchard",
            pattern: referencePatterns.path.source,
            title: "Start with / and omit trailing slashes, . and .. folders.",
          }),
        kind === "JiraBoard" &&
          field("site", "Jira hostname", {
            maxlength: "253",
            placeholder: "orchard.atlassian.net",
            pattern: referencePatterns.site.source,
            title: "Enter a lowercase hostname without a protocol or path.",
          }),
        kind === "JiraBoard" && field("boardId", "Board ID", numeric),
        kind === "SentryProject" &&
          field("organization", "Organisation slug", {
            pattern: referencePatterns.slug.source,
            title: "Use lowercase letters, numbers, hyphens and underscores.",
          }),
        kind === "SentryProject" && field("projectId", "Sentry project ID", numeric),
        kind === "AwsAccount" &&
          field("accountId", "AWS account ID", {
            inputmode: "numeric",
            pattern: referencePatterns.accountId.source,
            title: "Enter all 12 digits.",
          }),
        kind === "AwsAccount" &&
          field("region", "Region", {
            placeholder: "ap-southeast-2",
            pattern: referencePatterns.slug.source,
          }),
        field("resource", "Resource", { placeholder: "Member portal" }),
        field("environment", "Environment", { placeholder: "Staging" }),
        field("purpose", "Purpose"),
      ),
      h.div.class("flex flex-wrap gap-2").children(
        h.button
          .class(primary)
          .attrs({ type: "submit", "aria-disabled": blocked ? "true" : "false" })
          .children("Save reference"),
        h.button
          .class(action)
          .attr("type", "button")
          .disabled(blocked)
          .on("click", Message.ClosedReference())
          .children("Cancel"),
        editing &&
          h.button
            .class(action + " sm:ml-auto")
            .attr("type", "button")
            .disabled(blocked)
            .on("click", () =>
              Message.Submit({
                command: {
                  _tag: "RemoveReference",
                  ...editing,
                  projectId: project.projectId,
                  commandId: SecureRandom.uuidV4Unsafe(),
                },
              }),
            )
            .children("Remove reference"),
      ),
    );
}

function referenceScope(item: Pick<ProjectReference, "resource" | "environment">) {
  const environment = item.environment
    ? `Environment: ${visibleSpaces(item.environment)}`
    : "No environment specified";

  const resource = item.resource ? `Resource: ${visibleSpaces(item.resource)}` : "Whole project";

  return `${resource} · ${environment}`;
}

function references(h: Html.H<Message>, model: Model, project: Project, snapshot: ProjectSnapshot) {
  const blocked = locked(model);

  return h.section.class("rounded-xl border border-line bg-surface px-5 py-3").children(
    h.div.class("flex flex-wrap items-center justify-between gap-2").children(
      h.h3
        .class("font-semibold")
        .ref(contextHeading)
        .attr("tabindex", "-1")
        .children("Project references"),
      !model.draft &&
        h.button
          .class(action)
          .disabled(blocked)
          .on("click", Message.OpenedReference({ value: draft() }))
          .children("Add reference"),
    ),
    h.p
      .class("pb-3 text-ink-muted")
      .children(
        "References don't grant access or enable history imports. Leave credentials out. If you link a folder inside an approved checkout, the importer skips sessions that use that folder, even in this project.",
      ),
    model.draft && referenceForm(h, model.draft, project, snapshot, blocked),
    project.references.length === 0 &&
      !model.draft &&
      h.p
        .class("border-t border-line py-3 text-ink-muted")
        .children("Add a working folder, Jira board, Sentry project or AWS account."),
    project.references.map((item) => {
      const scope = referenceScope(item);

      const target = ReferenceTarget.match(item.target, {
        Folder: ({ machineId, path }) =>
          `${snapshot.machines.find((m) => m.machineId === machineId)?.label ?? "Unavailable"} · ${machineId} · ${visibleSpaces(path)}`,
        JiraBoard: ({ site, boardId }) => `${site} · Board ${boardId}`,
        SentryProject: ({ organization, projectId }) => `${organization} · Project ${projectId}`,
        AwsAccount: ({ accountId, region }) => (region ? `${accountId} · ${region}` : accountId),
      });

      return h.div
        .key(item.linkId)
        .class("flex items-start justify-between gap-2 border-t border-line py-3")
        .children(
          h.div
            .class("min-w-0 space-y-1")
            .children(
              h.h4.class("font-medium").children(item.label, " · ", kinds[item.target._tag]),
              h.p.class("font-mono text-[13px]").children(target),
              h.p.children(item.purpose),
              h.p.class("text-ink-muted").children(scope),
            ),
          h.button
            .class(action + " shrink-0")
            .disabled(blocked || model.draft !== null)
            .attr("aria-label", `Edit reference for ${item.label} · ${target} · ${scope}`)
            .on("click", Message.OpenedReference({ value: draft(item) }))
            .children("Edit"),
        );
    }),
  );
}

function findByFolder(h: Html.H<Message>, model: Model, snapshot: ProjectSnapshot) {
  const { machineId, path } = model.location;

  const unavailable = new Set(
    snapshot.projects.flatMap(linkedFolders).map((folder) => folder.machineId),
  );

  for (const machine of snapshot.machines) {
    unavailable.delete(machine.machineId);
  }

  const machines = [
    ...snapshot.machines,
    ...Array.from(unavailable, (id) => ({ machineId: id, label: "Unavailable" })),
  ];

  const isPath = Schema.is(ProjectLocation.fields.path);
  const incomplete = path.endsWith("/") && isPath(`${path}x`);
  const invalid = path !== "" && !incomplete && !isPath(path);

  const result = Schema.is(ProjectLocation)(model.location)
    ? locateProjects(snapshot, model.location)
    : null;

  const editing = model.draft !== null || draftingLink(model);

  return h.details.class("rounded-xl border border-line bg-surface px-4").children(
    h.summary.class("cursor-pointer py-3 font-medium").children("Find projects by folder"),
    h.div.class("space-y-3 pb-4").children(
      h.p
        .class("text-ink-muted")
        .children(
          "Search linked folders and known checkouts, including archived copies. Matches update as you type.",
        ),
      h.div.class("grid gap-3 sm:grid-cols-2").children(
        h.label.class("min-w-0").children(
          "Machine to search",
          h.select
            .class(input)
            .value(machineId)
            .on("change", ({ value }) => Message.ChangedLocation({ machineId: value, path }))
            .children(machineOptions(h, machines, machineId)),
        ),
        h.label.class("min-w-0").children(
          "Folder path",
          h.input
            .class(input)
            .attrs({
              type: "search",
              name: "folder",
              autocomplete: "off",
              autocapitalize: "none",
              spellcheck: "false",
              placeholder: "/work/orchard",
              "aria-describedby": invalid ? "folder-hint folder-feedback" : "folder-hint",
              ...(invalid && { "aria-invalid": "true" }),
            })
            .value(path)
            .on("input", ({ value }) => Message.ChangedLocation({ machineId, path: value })),
        ),
      ),
      h.p
        .attr("id", "folder-hint")
        .class("text-ink-muted")
        .children(
          incomplete
            ? "Finish the path with a folder name."
            : "Use the full path without a trailing slash. Capitalisation and spaces must match.",
        ),
      h.p
        .attrs({ role: "status", id: "folder-feedback" })
        .class(invalid ? "text-danger" : "empty:sr-only")
        .children(
          invalid &&
            "Check the folder path. Start with / and leave out empty, . or .. segments. Use up to 4096 characters.",
          !machineId && isPath(path) && machinePrompt(machines),
          result &&
            (result.matches.length === 0
              ? "No matching projects. Check the machine, folder and capitalisation."
              : result.matches.length === 1
                ? "One matching project."
                : "Several projects match. Check the links before choosing one."),
        ),
      result &&
        h.p
          .class("font-mono text-[13px] text-ink-muted")
          .children(
            `${result.machine ?? "Unavailable"} · ${result.machineId} · ${visibleSpaces(path)}`,
          ),
      editing &&
        result?.matches.some((item) => item.projectId !== model.projectId) &&
        h.p.children("Save or cancel your edit before switching projects."),
      result?.matches.map(({ projectId, folders, links }) => {
        const name = projectName(snapshot, projectId);

        return h.section
          .key(projectId)
          .class("space-y-2 border-t border-line pt-3")
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.h2.class("font-semibold").children(name),
              projectId === model.projectId
                ? h.span.class("text-ink-muted").children("Selected project")
                : h.button
                    .class(action)
                    .disabled(locked(model) || editing)
                    .attr("aria-label", `Show ${name}`)
                    .on("click", Message.OpenedMatch({ projectId }))
                    .children("Show"),
            ),
            folders.map((item) =>
              h.div
                .key(item.linkId)
                .children(
                  h.h3.class("font-medium").children(item.label, " · Working folder"),
                  h.p.class("font-mono text-[13px]").children(visibleSpaces(item.path)),
                  h.p.children(item.purpose),
                  h.p.class("text-ink-muted").children(referenceScope(item)),
                ),
            ),
            links.map((item) =>
              h.div
                .key(item.linkId)
                .children(
                  h.h3.class("font-medium").children(item.key),
                  item.purpose && h.p.children(item.purpose),
                  h.ul
                    .class("divide-y divide-line")
                    .children(item.copies.map((copy) => copyRow(h, copy))),
                ),
            ),
          );
      }),
    ),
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
        h.div.class("min-w-0").children(
          h.div.class("flex flex-wrap items-center gap-x-2").children(
            h.h2
              .class("text-base font-semibold scroll-mt-48")
              .attr("tabindex", "-1")
              .ref(projectHeading)
              .children(project.name),
            h.button
              .class(action)
              .disabled(locked(model))
              .on("click", Message.OpenedHistory())
              .children(
                "Browse sessions",
                h.span
                  .class("sr-only")
                  .children(` for ${projectName(snapshot, project.projectId)}`),
              ),
          ),
          h.p.class("mt-1 font-mono text-xs text-ink-muted").children(project.projectId),
        ),
        snapshot.projects.length > 1 &&
          h.select
            .class("min-h-9 max-w-full rounded-md border border-ink-muted bg-surface px-2")
            .attr("aria-label", "Switch project")
            .disabled(locked(model) || model.draft !== null)
            .value(project.projectId)
            .on("change", ({ value }) => Message.Selected({ projectId: value }))
            .children(
              snapshot.projects.map((item) =>
                h.option
                  .key(item.projectId)
                  .attr("value", item.projectId)
                  .children(projectName(snapshot, item.projectId)),
              ),
            ),
      ),
      !model.draft && linkForm(h, model, project, snapshot),
    ),
    references(h, model, project, snapshot),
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
        .class("scroll-mt-56 text-base font-semibold lg:scroll-mt-20")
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
        !model.draft &&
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
        .attrs({ role: "status", tabindex: "-1" })
        .ref(status)
        .class("scroll-mt-48 space-y-1 empty:sr-only")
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
                "No changes made. Check the existing project, repository link or reference for a duplicate.",
              Saved: () => h.p.class("text-clean").children("Changes saved."),
              Conflict: () =>
                "Check for a duplicate. If the saved details have changed, copy your edits, choose Cancel and reopen the latest version.",
              Invalid: () => "The hub refused the change. Check the fields and try again.",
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
          .children("No projects yet. Create one to link repositories, folders and services."),
      snapshot !== null &&
        project !== undefined && [
          findByFolder(h, model, snapshot),
          projectDetails(h, model, project, snapshot),
        ],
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
        model.screen === "History" || model.edit._tag === "Denied"
          ? undefined
          : {
              owner: props.owner,
              visit: model.visit,
              slower: model.slower && model.edit._tag !== "Waiting",
            },
      onChange: () => Message.Received(),
    },
  },
})
  .make({
    init: ($) => $.set(initial).run(focusHeading),
    update: {
      ToggledRefresh: ($) => $.evolve({ slower: !$.model.slower }),
      OpenedHistory: ($) => $.evolve({ screen: "History" }),
      ClosedHistory: ($) =>
        $.evolve({ screen: "Returning", visit: $.model.visit + 1 }).run(focusHeading),
      Received: ($) => {
        const snapshot = snapshotOf($.queries.projects);
        const { projectId, edit } = $.model;

        return $.evolve({
          screen: "Projects",
          projectId: projectId ?? snapshot?.projects[0]?.projectId ?? null,
          edit: edit._tag === "Waiting" ? saved(snapshot, edit.receipt) : edit,
        });
      },
      ChangedLocation: ($, { machineId, path }) => $.evolve({ location: { machineId, path } }),
      OpenedMatch: ($, { projectId }) =>
        $.evolve({ projectId, edit: Edit.Idle() }).run(
          HtmlCommand.focus(projectHeading, () => Component.noop),
        ),
      Selected: ($, { projectId }) =>
        $.evolve({ projectId, ...emptyLink, draft: null, edit: Edit.Idle() }),
      Named: ($, { name }) => $.evolve({ name }),
      Picked: ($, { key }) => $.evolve({ key }),
      Described: ($, { purpose }) => $.evolve({ purpose }),
      OpenedReference: ($, { value }) =>
        $.evolve({ draft: value, edit: Edit.Idle() }).run(
          HtmlCommand.focus(editorHeading, () => Component.noop),
        ),
      Drafted: ($, { value }) => $.evolve({ draft: value }),
      ClosedReference: ($) => $.evolve({ draft: null, edit: Edit.Idle() }).run(focusContext),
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
      Cancel: ($) =>
        $.evolve({ ...emptyLink, edit: Edit.Idle() }).run(
          HtmlCommand.focus(projectHeading, () => Component.noop),
        ),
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
      Committed: ($, { receipt, created }) => {
        if (receipt.status === "Unchanged") {
          return $.evolve({ edit: Edit.Unchanged() }).run(focusStatus);
        }

        const result = $.evolve({
          ...($.model.draft === null && emptyLink),
          draft: null,
          name: created ? "" : $.model.name,
          projectId: receipt.projectId,
          edit: saved(snapshotOf($.queries.projects), receipt),
        });

        return $.model.draft ? result.run(focusContext) : result;
      },
      Failed: ($, { command, error }) => {
        switch (error.reason) {
          case "Unavailable":
            return $.evolve({ edit: Edit.Unknown({ command }) }).run(focusStatus);
          case "Denied":
            return { ...initial, edit: Edit.Denied() };
          case "Conflict":
            return $.evolve({ edit: Edit.Conflict() }).run(focusStatus);
          case "Invalid":
            return $.evolve({ edit: Edit.Invalid() }).run(focusStatus);

          default: {
            const _exhaustive: never = error.reason;

            return _exhaustive;
          }
        }
      },
    },
    view: (h, model) => {
      if (model.screen === "Returning") {
        return view(h, model, AsyncResult.initial(true));
      }

      if (model.screen !== "History" || model.projectId === null) {
        return view(h, model, h.queries.projects);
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
  .pipe(Component.provide(LiveProjects.layer));
