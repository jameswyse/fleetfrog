import { Effect, Schedule, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import {
  ProjectCommand,
  ProjectError,
  ProjectLocation,
  ProjectSnapshot,
  linkedFolders,
  locateProjects,
  projectClient,
  referencePatterns,
} from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { serviceTarget } from "./destinations.ts";
import { directory, sidebar, copyRow, chooser, referenceContext } from "./directory.ts";
import { icon } from "./directoryIcons.ts";
import {
  Edit,
  Model,
  Page,
  Message,
  action,
  primary,
  input,
  locked,
  editing as editingProject,
  subtle,
} from "./directoryModel.ts";
import { projectName, visibleSpaces } from "./projectLabels.ts";
import { type Draft, Kind, kinds, saveReference } from "./referenceDraft.ts";

import type { Project, ProjectReference, ProjectReceipt } from "@fleetfrog/protocol/projects";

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
        Stream.map(
          (snapshot) =>
            snapshot && {
              ...snapshot,
              projects: snapshot.projects.toSorted(
                (a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId),
              ),
            },
        ),
      ),
  );
}

export const save = Command.make(
  "Projects/save",
  { args: { owner: Schema.String, command: ProjectCommand } },
  ({ owner, command }) =>
    projectClient({ owner })
      .execute(command)
      .pipe(
        Effect.match({
          onSuccess: (receipt) => Message.Committed({ receipt }),
          onFailure: (error) => Message.Failed({ command, error }),
        }),
      ),
);

const copyPath = Command.make("Projects/copy", { args: { path: Schema.String } }, ({ path }) =>
  Effect.tryPromise(() => navigator.clipboard.writeText(path)).pipe(
    Effect.match({
      onSuccess: () => Message.Copied({ notice: "Path copied." }),
      onFailure: () =>
        Message.Copied({ notice: "Couldn’t copy. Select the path and copy it manually." }),
    }),
  ),
);

const closed = {
  key: "",
  title: "",
  purpose: "",

  page: Page.Browse(),
  confirm: false,
  menu: false,
  sidebar: false,
  partial: false,
  importing: false,
  selected: [],
  copied: "",
  edit: Edit.Idle(),
  name: "",
};

const initial: Model = {
  ...closed,
  managing: false,
  filter: "",
  projectId: null,
  location: { machineId: "", path: "" },
  screen: "Projects",
  visit: 0,
  slower: false,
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

const status = Html.ref("Project status", "div");
const focusStatus = HtmlCommand.focus(status, () => Component.noop);
const heading = Html.ref("Projects", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);
const projectHeading = Html.ref("Selected project", "h2");
const focusProject = HtmlCommand.focus(projectHeading, () => Component.noop);
const repository = Html.ref("Repository", "select");
const focusRepository = HtmlCommand.focus(repository, () => Component.noop);

const lineBreak = /[\r\n]/u;

function cancel(h: Html.H<Message>, model: Model) {
  return h.button
    .class(action)
    .attr("type", "button")
    .disabled(locked(model))
    .on("click", Message.Cancel())
    .children("Cancel");
}

function savedReference(item: ProjectReference) {
  const { target } = item;

  const identifier =
    target._tag === "Folder"
      ? target.machineId + " · " + visibleSpaces(target.path)
      : serviceTarget(target).id;

  return [item.label, identifier, referenceContext(item)].filter(Boolean).join(" · ");
}

function remove(
  h: Html.H<Message>,
  model: Model,
  label: string,
  identifier: string,
  command: () => ProjectCommand,
) {
  return h.div.class("ml-auto flex flex-wrap items-center gap-2").children(
    model.confirm &&
      h.span.children("Remove ", h.strong.children(identifier), " from the project?"),
    h.button
      .class(action)
      .attr("type", "button")
      .disabled(locked(model))
      .on("click", () =>
        model.confirm ? Message.Submit({ command: command() }) : Message.Confirm({ confirm: true }),
      )
      .children(model.confirm ? "Confirm removal" : label),
    model.confirm &&
      h.button
        .class(action)
        .attr("type", "button")
        .disabled(locked(model))
        .on("click", Message.Confirm({ confirm: false }))
        .children("Keep link"),
  );
}

const validKey = Schema.is(ProjectCommand.cases.Link.fields.key);

function linkForm(
  h: Html.H<Message>,
  model: Model,
  project: Project,
  snapshot: ProjectSnapshot,
  correcting: Extract<typeof Page.Type, { _tag: "Repository" }>,
) {
  const { key, purpose, title } = model;

  const available = snapshot.repositories.filter(
    (repo) =>
      validKey(repo.key) &&
      !project.links.some((link) => link.key === repo.key && link.linkId !== correcting.linkId),
  );

  const original = project.links.find((link) => link.linkId === correcting.linkId);

  if (original !== undefined && !available.some((repo) => repo.key === original.key)) {
    available.push({
      key: original.key,
      label: original.copies.length === 0 ? "No known copies" : "Archived",
    });
  }

  const unavailable = key !== "" && !available.some((repo) => repo.key === key);
  const blocked = locked(model);

  return h.form
    .class("grid gap-4")
    .on("submit", () => {
      const common = {
        commandId: SecureRandom.uuidV4Unsafe(),
        projectId: project.projectId,
        key,
        title: title.trim(),
        purpose: purpose.trim(),
      };

      return Message.Submit({
        command: {
          ...common,
          _tag: "Correct",
          linkId: correcting.linkId,
          revision: correcting.revision,
        },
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
      h.label.children(
        "Title (optional)",
        h.input
          .class(input)
          .attrs({ name: "title", maxlength: "100", placeholder: "Use repository name" })
          .disabled(blocked)
          .value(title)
          .on("input", ({ value }) => Message.Titled({ title: value })),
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
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.button
          .class(primary)
          .attrs({ type: "submit", "aria-disabled": blocked ? "true" : "false" })
          .children("Save link"),
        cancel(h, model),
        original &&
          remove(h, model, "Unlink repository", visibleSpaces(original.key), () => ({
            _tag: "Unlink",
            projectId: project.projectId,
            commandId: SecureRandom.uuidV4Unsafe(),
            linkId: correcting.linkId,
            revision: correcting.revision,
          })),
      ),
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
  model: Model,
) {
  const blocked = locked(model);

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
  const savedItem = project.references.find((item) => item.linkId === editing?.linkId);

  return h.form
    .class("space-y-4 border-t border-line py-4")
    .on("submit", () => Message.Submit({ command: saveReference(project.projectId, value) }))
    .children(
      h.p
        .class("text-ink-muted")
        .children(
          "Links don’t grant access or enable imports. Leave credentials out.",
          kind === "Folder" &&
            " Linking a folder inside an approved checkout excludes its sessions from history, even in this project.",
        ),
      h.div.class("grid gap-3 sm:grid-cols-2").children(
        kind !== "Folder" &&
          h.label.children(
            "Service",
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
                Object.entries(kinds)
                  .filter(([key]) => key !== "Folder")
                  .map(([key, label]) => h.option.attr("value", key).children(label)),
              ),
          ),
        field("label", "Title"),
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
          .on("click", Message.Cancel())
          .children("Cancel"),
        editing &&
          savedItem &&
          remove(h, model, "Remove reference", savedReference(savedItem), () => ({
            _tag: "RemoveReference",
            ...editing,
            projectId: project.projectId,
            commandId: SecureRandom.uuidV4Unsafe(),
          })),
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

  const isEditing = editingProject(model);

  return h.details
    .attr("aria-label", "Find projects by folder")
    .class("rounded-xl border border-line bg-surface px-4")
    .children(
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
        isEditing &&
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
                      .disabled(locked(model) || isEditing)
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

function projectForm(
  h: Html.H<Message>,
  model: Model,
  snapshot: ProjectSnapshot,
  project: Project | undefined,
) {
  const { page, projectId } = model;
  const blocked = locked(model);
  const importing = page._tag === "Import";
  const linking = page._tag === "LinkMany";
  const picking = importing || linking;
  const linked = new Set(linking ? project?.links.map((link) => link.key) : []);
  const candidates = snapshot.repositories.filter((item) => !linked.has(item.key));
  const selected = new Set(model.selected);

  const unavailable = model.selected.filter((key) => !candidates.some((item) => item.key === key));

  const submitLabel = picking
    ? linking
      ? "Link repositories"
      : "Import project"
    : page._tag === "Rename"
      ? "Save name"
      : "Create project";

  const choices = [...candidates, ...unavailable.map((key) => ({ key, label: "Unavailable" }))];

  return h.form
    .class("grid max-w-xl gap-5")
    .on("submit", () => {
      if (linking) {
        return Message.LinkSelected();
      }

      const common = { name: model.name.trim(), commandId: SecureRandom.uuidV4Unsafe() };

      return Message.Submit({
        command:
          page._tag === "Rename" && projectId !== null
            ? { ...common, _tag: "Rename", projectId, revision: page.revision }
            : { ...common, _tag: "Create", projectId: SecureRandom.uuidV4Unsafe() },
      });
    })
    .children(
      !linking &&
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
      picking &&
        h.fieldset.class("min-w-0 space-y-2").children(
          h.legend
            .class("font-semibold")
            .children("Repositories · " + String(selected.size) + " selected"),
          h.p
            .class("text-ink-muted")
            .children("Choose repositories to link. Files stay on their machines."),
          !choices.length &&
            h.p.children(
              snapshot.repositories.length
                ? "All repositories in inventory are linked."
                : "Scan a machine to add repositories to inventory.",
            ),
          unavailable.length > 0 &&
            h.p.attr("role", "alert").children("Deselect unavailable repositories to continue."),
          h.div
            .class(
              "max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface",
            )
            .children(
              choices.map(({ label, key }) =>
                h.label
                  .key(key)
                  .class("flex cursor-pointer items-center gap-3 px-4 py-2 hover:bg-accent-soft")
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .class("size-4 shrink-0 accent-accent")
                      .disabled(blocked || !validKey(key))
                      .checked(selected.has(key))
                      .on("change", ({ checked }) => Message.Checked({ key, checked })),
                    h.span.children(
                      label,
                      !validKey(key) && " · Unsupported repository key",
                      h.span.class("block text-xs text-ink-muted").children(key),
                    ),
                  ),
              ),
            ),
        ),
      h.div.class("flex gap-2").children(
        h.button
          .class(primary)
          .attr("type", "submit")
          .disabled(blocked || (picking && (!selected.size || Boolean(unavailable.length))))
          .children(submitLabel),
        cancel(h, model),
      ),
    );
}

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
        .children(icon(h, "branch")),
      h.span
        .class(
          "relative rounded-2xl bg-accent-soft p-4 ring-4 ring-canvas [&>svg]:size-9 [&>svg]:stroke-[1.5]",
        )
        .children(icon(h, "project")),
      h.span
        .class(
          "absolute right-1 rotate-12 rounded-xl border border-line bg-surface p-3 [&>svg]:size-5",
        )
        .children(icon(h, "folder")),
    );
}

function firstProject(h: Html.H<Message>) {
  return h.div.class("mx-auto max-w-md text-center").children(
    projectMark(h),
    h.h2
      .class("mt-4 text-2xl font-semibold tracking-tight")
      .attr("tabindex", "-1")
      .ref(projectHeading)
      .children("Start your first project"),
    h.p
      .class("mx-auto mt-2 max-w-sm text-base text-balance text-ink-muted")
      .children("Keep repositories, services and working folders together across your machines."),
    h.div
      .class("mx-auto mt-6 flex max-w-60 flex-col justify-center gap-3 sm:max-w-none sm:flex-row")
      .children(
        h.button
          .class(primary + " min-h-11")
          .on("click", Message.Opened({ page: Page.Create() }))
          .children(icon(h, "plus"), "Create project"),
        h.button
          .class(action + " min-h-11 border border-line bg-surface text-ink")
          .on("click", Message.Opened({ page: Page.Import() }))
          .children(icon(h, "import"), "Import from inventory"),
      ),
  );
}

function afterRemoval(snapshot: ProjectSnapshot) {
  return {
    ...closed,
    managing: false,
    filter: "",
    screen: "Projects" as const,
    projectId: snapshot.projects[0]?.projectId ?? null,
    ...(snapshot.projects.length === 0 && { slower: false }),
  };
}

function creatingProject(page: typeof Page.Type) {
  return page._tag === "Create" || page._tag === "Import";
}

function workspace(
  h: Html.H<Message>,
  model: Model,
  project: Project | undefined,
  snapshot: ProjectSnapshot,
) {
  const { page, managing } = model;

  const name = Page.match(page, {
    Browse: () => project?.name ?? "Projects",

    Rename: () => "Rename project",
    Delete: () => "Delete project?",
    Create: () => "Create project",
    Import: () => "Import from inventory",
    Repository: () => "Edit repository",
    LinkMany: () => "Link repositories",
    Reference: ({ value }) =>
      (value.editing ? "Edit " : "Add ") + (value.kind === "Folder" ? "folder" : "service"),
  });

  const overview = !editingProject(model);
  const creating = creatingProject(page);
  const blocked = locked(model);

  if (!project && !creating) {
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
          cancel(h, model),
          !changed &&
            h.button
              .class(
                "min-h-10 rounded-md bg-danger px-3 font-medium text-surface disabled:opacity-60",
              )
              .disabled(blocked)
              .on("click", () =>
                Message.Submit({
                  command: {
                    _tag: "Delete",
                    projectId: project.projectId,
                    revision: page.revision,
                    commandId: SecureRandom.uuidV4Unsafe(),
                  },
                }),
              )
              .children("Delete project"),
        ),
      );
    }

    if (creating || page._tag === "Rename" || page._tag === "LinkMany") {
      return projectForm(h, model, snapshot, project);
    }

    if (project) {
      if (page._tag === "Reference") {
        return referenceForm(h, page.value, project, snapshot, model);
      }

      if (page._tag === "Repository") {
        return linkForm(h, model, project, snapshot, page);
      }

      return directory(h, model, project, snapshot);
    }

    return null;
  }

  return h.div.class("space-y-6").children(
    h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line pb-5").children(
      overview &&
        project &&
        h.span
          .class(
            "flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent-text",
          )
          .children(icon(h, "project")),
      h.h2
        .class("min-w-0 scroll-mt-48 text-xl font-semibold tracking-tight lg:scroll-mt-20")
        .attrs({ tabindex: "-1" })
        .ref(projectHeading)
        .children(name),
      overview &&
        project &&
        managing &&
        h.button
          .class(subtle)
          .attrs({ "aria-label": "Rename project", title: "Rename project" })
          .disabled(blocked)
          .on("click", Message.Opened({ page: Page.Rename({ revision: project.revision }) }))
          .children(icon(h, "edit")),
      project &&
        !creating &&
        page._tag !== "Delete" &&
        h.div.class("ml-auto flex flex-wrap items-center gap-2").children(
          h.button
            .class(action)
            .disabled(blocked)
            .on("click", Message.OpenedHistory())
            .children(
              "Browse sessions",
              h.span.class("sr-only").children(" for " + projectName(snapshot, project.projectId)),
            ),
          overview &&
            h.button
              .class(managing ? primary : action + " border border-line bg-surface text-ink")
              .disabled(blocked)
              .on("click", Message.ToggledManagement())
              .children(icon(h, managing ? "done" : "edit"), managing ? "Done" : "Edit project"),
        ),
      project &&
        !overview &&
        !creating &&
        h.p.class("basis-full text-ink-muted").children(projectName(snapshot, project.projectId)),
      project &&
        overview &&
        managing &&
        h.code.class("basis-full text-xs text-ink-muted").children(project.projectId),
    ),
    body(),
    overview &&
      project &&
      managing &&
      h.button
        .class(
          "min-h-10 rounded-md px-2.5 font-medium text-danger hover:bg-danger-soft disabled:opacity-60",
        )
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Delete({ revision: project.revision }) }))
        .children("Delete project"),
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

  const waitingForCreation = !denied && creatingProject(model.page) && edit._tag === "Waiting";
  const populated = snapshot !== null && snapshot.projects.length > 0;
  const centered = !snapshot || (!populated && model.page._tag === "Browse");

  return h.div
    .class(
      "flex-1 text-sm wrap-anywhere " +
        (populated ? "md:grid md:grid-cols-[16rem_minmax(0,1fr)]" : "flex flex-col"),
    )
    .children(
      h.h1.class("sr-only").attr("tabindex", "-1").ref(heading).children("Projects"),
      populated &&
        h.aside
          .class("border-b border-line bg-surface md:border-r md:border-b-0")
          .children(
            h.div
              .class("md:sticky md:top-32 lg:top-(--app-header-height)")
              .children(sidebar(h, model, snapshot)),
          ),
      h.div
        .class(
          "mx-auto w-full min-w-0 max-w-5xl px-4 py-5 sm:px-8 sm:py-6 " +
            (centered ? "flex flex-1 flex-col justify-center text-center" : "space-y-5"),
        )
        .children(
          h.div
            .attrs({ role: "status", tabindex: "-1" })
            .ref(status)
            .class("scroll-mt-48 space-y-1 empty:sr-only")
            .children(
              model.copied && !denied && h.p.children(model.copied),
              model.partial &&
                !denied &&
                h.p.children(
                  "Some repositories couldn’t be linked. Check the project before adding the missing links.",
                ),
              denied &&
                "You don't have access to these projects. Sign in again. If you lost a reply, check whether your change was saved before trying again.",
              !denied &&
                snapshot === null &&
                (AsyncResult.isInitial(result)
                  ? h.div
                      .class("flex flex-col items-center gap-4 font-medium text-ink-muted")
                      .children(
                        h.div
                          .class(
                            "relative grid size-16 place-items-center text-accent-text [&>svg]:size-7",
                          )
                          .children(
                            h.span.class(
                              "absolute inset-0 rounded-full border-[3px] border-accent/15 border-t-accent motion-safe:animate-spin",
                            ),
                            icon(h, "project"),
                          ),
                        "Loading projects…",
                      )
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
                    model.page._tag === "Delete"
                      ? null
                      : "Check for a duplicate. If the saved details have changed, copy your edits, choose Cancel and reopen the latest version.",
                  Invalid: () => "The hub refused the change. Check the fields and try again.",
                }),
            ),
          edit._tag === "Unknown" &&
            snapshot !== null &&
            h.button
              .class(action)
              .on("click", Message.Submit({ command: edit.command }))
              .children("Retry"),
          waitingForCreation
            ? h.button
                .class(action)
                .on("click", Message.Cancel())
                .children(model.page._tag === "Import" ? "Stop import" : "Back to projects")
            : snapshot && workspace(h, model, project, snapshot),
          snapshot &&
            project &&
            !creatingProject(model.page) &&
            model.page._tag !== "Delete" &&
            findByFolder(h, model, snapshot),
        ),
    );
}

function nextLink(owner: string, projectId: string, keys: readonly string[]) {
  const [key, ...selected] = keys;

  if (key === undefined) {
    return null;
  }

  return {
    change: { ...closed, projectId, selected, importing: true, edit: Edit.Saving() },
    request: save.make({
      owner,
      command: {
        _tag: "Link",
        projectId,
        commandId: SecureRandom.uuidV4Unsafe(),
        linkId: SecureRandom.uuidV4Unsafe(),
        key,
        purpose: "",
      },
    }),
  };
}

function afterSave(owner: string, model: Model, projectId: string, edit: typeof Edit.Type) {
  const creating = creatingProject(model.page);
  const next = nextLink(owner, projectId, model.selected);

  return {
    change: {
      ...(next?.change ?? { ...closed, projectId, edit }),
      managing: !creating && model.managing,
      filter: creating || model.page._tag === "Rename" ? "" : model.filter,
    },
    request: next?.request ?? focusProject,
  };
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
              slower:
                model.slower && model.edit._tag !== "Waiting" && model.edit._tag !== "Conflict",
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
        const { projectId, edit, page } = $.model;

        if (!snapshot) {
          return $.evolve({ screen: "Projects" });
        }

        const selected = snapshot.projects.find((p) => p.projectId === projectId);
        const progress = edit._tag === "Waiting" ? saved(snapshot, edit.receipt) : edit;

        if (creatingProject(page)) {
          if (edit._tag === "Waiting" && progress._tag === "Saved") {
            const next = afterSave($.props.owner, $.model, edit.receipt.projectId, progress);

            return $.evolve(next.change).run(next.request);
          }

          return $.evolve({
            projectId: selected?.projectId ?? snapshot.projects[0]?.projectId ?? null,
          });
        }

        if (projectId && !selected && edit._tag !== "Saving" && edit._tag !== "Unknown") {
          return $.evolve(afterRemoval(snapshot)).run(focusProject);
        }

        return $.evolve({
          screen: "Projects",
          projectId: projectId ?? snapshot.projects[0]?.projectId ?? null,
          edit: progress,
        });
      },
      ChangedLocation: ($, { machineId, path }) => $.evolve({ location: { machineId, path } }),
      OpenedMatch: ($, { projectId }) =>
        $.evolve({ ...closed, projectId, managing: false, filter: "" }).run(focusProject),
      Selected: ($, { projectId }) =>
        $.evolve({ ...closed, projectId, managing: false }).run(focusProject),
      Filtered: ($, { filter }) => $.evolve({ filter, menu: false }),
      ToggledManagement: ($) =>
        $.evolve({ ...closed, managing: !$.model.managing }).run(focusProject),
      ToggledSidebar: ($) => $.evolve({ sidebar: !$.model.sidebar, menu: false }),
      Menu: ($, { open }) =>
        open
          ? $.evolve({ menu: true })
          : $.evolve({ menu: false }).run(HtmlCommand.focus(chooser, () => Component.noop)),
      Confirm: ($, { confirm }) => $.evolve({ confirm }),
      Checked: ($, { key, checked }) =>
        $.evolve({
          selected: checked
            ? [...$.model.selected, key]
            : $.model.selected.filter((item) => item !== key),
        }),
      Titled: ($, { title }) => $.evolve({ title, confirm: false }),
      Copy: ($, { path }) => $.evolve({ copied: "" }).run(copyPath.make({ path })),
      Copied: ($, { notice }) => $.evolve({ copied: notice }),
      Named: ($, { name }) => $.evolve({ name }),
      Picked: ($, { key }) => $.evolve({ key, confirm: false }),
      Described: ($, { purpose }) => $.evolve({ purpose, confirm: false }),
      Opened: ($, { page }) => {
        const project = snapshotOf($.queries.projects)?.projects.find(
          (p) => p.projectId === $.model.projectId,
        );

        return $.evolve({
          ...closed,
          page,
          name: page._tag === "Rename" && project ? project.name : "",
        }).run(focusProject);
      },
      Drafted: ($, { value }) => $.evolve({ page: Page.Reference({ value }), confirm: false }),
      Correct: ($, { linkId }) => {
        const project = snapshotOf($.queries.projects)?.projects.find(
          (p) => p.projectId === $.model.projectId,
        );

        const link = project?.links.find((item) => item.linkId === linkId);

        if (link === undefined || locked($.model)) {
          return $.model;
        }

        return $.evolve({
          ...closed,
          page: Page.Repository({ linkId, revision: link.revision }),
          title: link.title ?? "",
          key: link.key,
          purpose: link.purpose,

          edit: Edit.Idle(),
        }).run(focusRepository);
      },
      Cancel: ($) =>
        $.evolve(closed).run(snapshotOf($.queries.projects) ? focusProject : focusStatus),
      LinkSelected: ($) => {
        const { projectId, selected } = $.model;

        if (!projectId || locked($.model) || $.model.page._tag !== "LinkMany") {
          return $.model;
        }

        const next = nextLink($.props.owner, projectId, selected);

        return next ? $.evolve(next.change).run(next.request) : $.model;
      },
      Submit: ($, { command }) => {
        const { edit } = $.model;

        if (
          snapshotOf($.queries.projects) === null ||
          (locked($.model) &&
            !(edit._tag === "Unknown" && command.commandId === edit.command.commandId))
        ) {
          return $.model;
        }

        return $.evolve({ edit: Edit.Saving(), copied: "" }).run(
          save.make({ owner: $.props.owner, command }),
        );
      },
      Committed: ($, { receipt }) => {
        const creating = creatingProject($.model.page);
        const snapshot = snapshotOf($.queries.projects);

        if (
          !creating &&
          snapshot &&
          !snapshot.projects.some((p) => p.projectId === receipt.projectId)
        ) {
          return $.evolve(afterRemoval(snapshot)).run(focusProject);
        }

        if (receipt.status === "Unchanged" && !$.model.importing) {
          return $.evolve({ edit: Edit.Unchanged() }).run(focusStatus);
        }

        const progress = saved(snapshot, receipt);

        if ($.model.page._tag === "Delete" || (creating && progress._tag === "Waiting")) {
          return $.evolve({ edit: progress, filter: "", managing: false }).run(focusStatus);
        }

        const next = afterSave($.props.owner, $.model, receipt.projectId, progress);

        return $.evolve(next.change).run(next.request);
      },
      Failed: ($, { command, error }) => {
        const snapshot = snapshotOf($.queries.projects);

        if (
          error.reason === "Conflict" &&
          command._tag !== "Create" &&
          snapshot &&
          !snapshot.projects.some((p) => p.projectId === command.projectId)
        ) {
          return $.evolve(afterRemoval(snapshot)).run(focusProject);
        }

        if ($.model.importing && (error.reason === "Conflict" || error.reason === "Invalid")) {
          return $.evolve({ ...closed, partial: true }).run(focusStatus);
        }

        switch (error.reason) {
          case "Unavailable":
            return $.evolve({ edit: Edit.Unknown({ command }) }).run(focusStatus);
          case "Denied":
            return { ...initial, edit: Edit.Denied() };
          case "Conflict":
            return $.evolve({ edit: Edit.Conflict() }).run(
              command._tag === "Delete" ? focusProject : focusStatus,
            );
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
