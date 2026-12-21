import { Effect, Schedule, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import {
  ProjectCommand,
  ProjectError,
  projectClient,
  referencePatterns,
} from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { serviceTarget } from "./destinations.ts";
import { directory as projectDirectory, sidebar, referenceContext } from "./directory.ts";
import { icon as glyph, mark, serviceMarks } from "./directoryIcons.ts";
import {
  Snapshot,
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
import { directoryForm, groupSettings } from "./groups.ts";
import { badge, readIcon } from "./iconPicker.ts";
import { projectName, visibleSpaces } from "./projectLabels.ts";
import { type Draft, saveReference, jiraTarget } from "./referenceDraft.ts";

import type { ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type {
  Project,
  ProjectReference,
  ProjectReceipt,
  ProjectSnapshot,
} from "@fleetfrog/protocol/projects";

class LiveProjects extends Query.StreamService<LiveProjects>()("Projects/watch", {
  args: { owner: Schema.String, slower: Schema.Boolean, visit: Schema.Int },
  success: Schema.NullOr(Snapshot),
  error: ProjectError,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ owner, slower }) => {
    const client = projectClient({ owner });

    return client.watch(slower ? "1 minute" : "2 seconds").pipe(
      Stream.mapAccumEffect(
        () => null as ProjectDirectory | null,
        (previous, snapshot) =>
          Effect.gen(function* () {
            const directory = (yield* client.directory(previous?.revision ?? null)) ?? previous;

            if (!directory) {
              return yield* new ProjectError({ reason: "Unavailable" });
            }

            return [directory, [{ ...snapshot, directory }]] as const;
          }),
      ),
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
    );
  });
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

export const arrange = Command.make(
  "Projects/arrange",
  { args: { owner: Schema.String, change: DirectoryChange } },
  ({ owner, change }) =>
    projectClient({ owner })
      .arrange(change)
      .pipe(
        Effect.match({
          onSuccess: Message.SavedDirectory,
          onFailure: (error) => Message.FailedDirectory({ error }),
        }),
      ),
);

const closed = {
  icon: null,
  iconFilter: "",
  groupId: null,
  color: null,
  repoFilter: "",
  key: "",
  title: "",
  purpose: "",

  page: Page.Browse(),
  confirm: false,
  sidebar: false,
  partial: false,
  linking: false,
  selected: [],
  copied: "",
  edit: Edit.Idle(),
  name: "",
};

const initial: Model = {
  ...closed,
  expanded: [],
  managing: false,
  filter: "",
  projectId: null,
  screen: "Projects",
  visit: 0,
  collapsed: [],
};

function snapshotOf(result: AsyncResult.AsyncResult<Snapshot | null, ProjectError>) {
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
const jiraField = Html.ref("Jira URL", "input");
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
            h.option.attr("value", "").children("Choose a repository"),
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
        .children(
          machines.some((m) => m !== item && m.label === item.label)
            ? `${item.label} · ${item.machineId}`
            : item.label,
        ),
    ),
  ];
}

const titleExamples = {
  Folder: "Design notes",
  Jira: "Delivery",
  SentryProject: "Frontend errors",
  AwsAccount: "Production",
};

const remotePrefix = /^remote:/u;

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
    const optional =
      key === "purpose" || key === "region" || key === "resource" || key === "environment";

    return h.label
      .key(key)
      .class("block min-w-0")
      .children(
        label,
        optional && " (optional)",
        (key === "jiraUrl" ? h.input.ref(jiraField) : h.input)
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

  const invalidJira = kind === "Jira" && value.jiraUrl !== "" && !jiraTarget(value.jiraUrl);

  return h.form
    .class("space-y-5")
    .on("submit", () => {
      const command = saveReference(project.projectId, value);

      return command ? Message.Submit({ command }) : Message.InvalidJira();
    })
    .children(
      kind !== "Folder" &&
        !editing &&
        h.fieldset.class("grid grid-cols-3 gap-2").children(
          h.legend.class("sr-only").children("Service"),
          (["Jira", "SentryProject", "AwsAccount"] as const).map((key) => {
            const logo = serviceMarks[key];

            return h.label
              .class(
                "flex min-h-14 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-line bg-surface p-2 text-center font-medium focus-within:outline-2 has-checked:border-accent has-checked:bg-accent-soft sm:flex-row",
              )
              .children(
                h.input
                  .class("sr-only")
                  .attrs({ type: "radio", name: "service" })
                  .checked(kind === key)
                  .disabled(blocked)
                  .on("change", () => Message.Drafted({ value: { ...value, kind: key } })),
                mark(h, logo.path, logo.tone),
                logo.name,
              );
          }),
        ),
      h.div.class("grid min-w-0 gap-4 rounded-xl border border-line bg-surface p-5").children(
        field("label", "Title", {
          placeholder: titleExamples[kind],
        }),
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
        kind === "Jira" &&
          h.div.class("space-y-1.5").children(
            field("jiraUrl", "Jira project or board URL", {
              placeholder: "https://example.atlassian.net/browse/APP",
              maxlength: "512",
              type: "url",
              "aria-invalid": invalidJira ? "true" : "false",
              "aria-describedby": "jira-help",
            }),
            h.p
              .attr("id", "jira-help")
              .class(invalidJira ? "text-danger" : "text-xs text-ink-muted")
              .children(
                invalidJira
                  ? "Use an HTTPS Jira project or board link without credentials."
                  : "Paste the project link ending in /browse/KEY or the board link ending in /boards/123.",
              ),
          ),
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
        h.p
          .class("text-xs leading-relaxed text-ink-muted")
          .children(
            kind === "Folder"
              ? "Files stay on the machine. A folder inside an approved checkout excludes its sessions from history."
              : "This link doesn’t grant access. Leave out credentials.",
          ),
      ),
      h.details
        .class("rounded-xl border border-line bg-surface px-5")
        .children(
          h.summary.class("cursor-pointer py-4 font-medium").children("Additional details"),
          h.div
            .class("grid gap-4 pb-5")
            .children(
              field("purpose", "Purpose", { placeholder: "How should agents use this link?" }),
              field("resource", "Resource", { placeholder: "Member portal" }),
              field("environment", "Environment", { placeholder: "Staging" }),
            ),
        ),
      h.div.class("flex flex-wrap gap-2").children(
        h.button
          .class(primary)
          .attr("type", "submit")
          .disabled(blocked)
          .children(kind === "Folder" ? "Save folder" : "Save service"),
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

function projectForm(
  h: Html.H<Message>,
  model: Model,
  snapshot: ProjectSnapshot,
  project: Project | undefined,
) {
  const { page, projectId } = model;
  const blocked = locked(model);
  const linking = page._tag === "LinkMany";
  const linked = new Set(linking ? project?.links.map((link) => link.key) : []);
  const candidates = snapshot.repositories.filter((item) => !linked.has(item.key));
  const selected = new Set(model.selected);

  const unavailable = model.selected.filter((key) => !candidates.some((item) => item.key === key));

  const submitLabel = linking
    ? "Link repositories"
    : page._tag === "Rename"
      ? "Save name"
      : "Create project";

  const filter = model.repoFilter.trim().toLowerCase();

  const choices = [
    ...candidates.filter((item) => (item.label + " " + item.key).toLowerCase().includes(filter)),
    ...unavailable.map((key) => ({ key, label: "Unavailable" })),
  ];

  return h.form
    .class("mx-auto grid w-full gap-5 text-left " + (linking ? "max-w-xl" : "max-w-sm"))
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
      linking &&
        h.fieldset.class("min-w-0 space-y-2").children(
          h.legend
            .class("font-semibold")
            .children("Repositories · " + String(selected.size) + " selected"),
          h.label
            .class("flex items-center gap-2 rounded-lg border border-ink-muted bg-surface px-3")
            .children(
              glyph(h, "search"),
              h.input
                .class("min-h-11 min-w-0 flex-1 bg-transparent text-base sm:text-sm")
                .attrs({
                  "aria-label": "Search repositories",
                  type: "search",
                  placeholder: "Search repositories",
                })
                .value(model.repoFilter)
                .on(
                  "keydown",
                  ({ key, composing }) =>
                    key === "Enter" && !composing ? Message.SearchConfirmed() : undefined,
                  { preventDefault: true },
                )
                .on("input", ({ value }) => Message.SearchedRepos({ text: value })),
            ),

          !choices.length &&
            h.p.children(
              filter
                ? "No matching repositories."
                : snapshot.repositories.length
                  ? "All available repositories are linked."
                  : "Scan a machine to find repositories.",
            ),
          unavailable.length > 0 &&
            h.p.attr("role", "alert").children("Deselect unavailable repositories to continue."),
          h.div
            .class(
              "max-h-[44dvh] divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface",
            )
            .children(
              choices.map(({ label, key }) =>
                h.label
                  .key(key)
                  .class(
                    "flex cursor-pointer items-center gap-3 px-4 py-3 has-checked:bg-accent-soft hover:bg-canvas",
                  )
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .class("size-4 shrink-0 accent-accent")
                      .disabled(blocked || !validKey(key))
                      .checked(selected.has(key))
                      .on("change", ({ checked }) => Message.Checked({ key, checked })),
                    h.span
                      .class("min-w-0 font-medium")
                      .children(
                        label,
                        !validKey(key) && " · Unsupported repository key",
                        h.span
                          .class("block text-xs font-normal text-ink-muted")
                          .children(key.replace(remotePrefix, "")),
                      ),
                  ),
              ),
            ),
        ),
      h.div.class("flex gap-2").children(
        h.button
          .class(primary)
          .attr("type", "submit")
          .disabled(blocked || (linking && (!selected.size || Boolean(unavailable.length))))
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
          .on("click", Message.Opened({ page: Page.Create() }))
          .children(glyph(h, "plus"), "Create project"),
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
  };
}

function workspace(
  h: Html.H<Message>,
  model: Model,
  project: Project | undefined,
  snapshot: Snapshot,
) {
  const { page, managing } = model;

  const name = Page.match(page, {
    Browse: () => project?.name ?? "Projects",
    Group: ({ original }) => (original ? "Edit group" : "Create group"),
    Groups: () => "Project groups",
    Appearance: () => "Icon and group",

    Rename: () => "Rename project",
    Delete: () => "Delete project?",
    Create: () => "Create project",
    Repository: () => "Edit repository",
    LinkMany: () => "Link repositories",
    Reference: ({ value }) =>
      (value.editing ? "Edit " : "Add ") + (value.kind === "Folder" ? "folder" : "service"),
  });

  if (page._tag === "Groups" || page._tag === "Group" || page._tag === "Appearance") {
    return h.div
      .class("mx-auto w-full max-w-lg space-y-5")
      .children(
        h.h2
          .attr("tabindex", "-1")
          .ref(projectHeading)
          .class("text-2xl font-semibold tracking-tight")
          .children(name),
        page._tag === "Groups"
          ? groupSettings(h, model, snapshot)
          : directoryForm(h, model, snapshot),
      );
  }

  const appearance = snapshot.directory.appearances.find((a) => a.projectId === project?.projectId);

  if (page._tag === "Create" || page._tag === "Rename") {
    return h.div
      .class("mx-auto w-full max-w-md space-y-5 text-center")
      .children(
        projectMark(h),
        h.h2
          .attr("tabindex", "-1")
          .ref(projectHeading)
          .class("text-2xl font-semibold tracking-tight")
          .children(name),
        projectForm(h, model, snapshot, project),
        page._tag === "Rename" &&
          project &&
          h.button
            .class(action)
            .disabled(locked(model))
            .on("click", Message.OpenedHistory())
            .children("Browse sessions"),
      );
  }

  const overview = !editingProject(model);

  const blocked = locked(model);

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

    if (page._tag === "LinkMany") {
      return projectForm(h, model, snapshot, project);
    }

    if (project) {
      if (page._tag === "Reference") {
        return referenceForm(h, page.value, project, snapshot, model);
      }

      if (page._tag === "Repository") {
        return linkForm(h, model, project, snapshot, page);
      }

      return projectDirectory(h, model, project, snapshot);
    }

    return null;
  }

  return h.div.class(overview ? "space-y-6" : "mx-auto w-full max-w-xl space-y-5").children(
    h.div
      .class(
        overview
          ? "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line pb-5"
          : "flex flex-wrap items-center gap-2",
      )
      .children(
        overview &&
          h.button
            .class(
              "grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text hover:ring-1 hover:ring-accent [&>*]:size-6",
            )
            .attrs({ title: "Change icon and group", "aria-label": "Change icon and group" })
            .disabled(blocked)
            .on(
              "click",
              Message.Opened({ page: Page.Appearance({ revision: appearance?.revision ?? 0 }) }),
            )
            .children(badge(h, appearance?.icon ?? null, "project")),
        h.h2
          .class("min-w-0 scroll-mt-48 text-xl font-semibold tracking-tight lg:scroll-mt-20")
          .attrs({ tabindex: "-1" })
          .ref(projectHeading)
          .children(name),
        overview &&
          managing &&
          h.button
            .class(subtle)
            .attrs({ "aria-label": "Rename project", title: "Rename project" })
            .disabled(blocked)
            .on("click", Message.Opened({ page: Page.Rename({ revision: project.revision }) }))
            .children(glyph(h, "edit")),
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
                .class(managing ? primary : action + " border border-line bg-surface text-ink")
                .disabled(blocked)
                .on("click", Message.ToggledManagement())
                .children(glyph(h, managing ? "done" : "edit"), managing ? "Done" : "Edit project"),
          ),
        !overview &&
          h.p.class("basis-full text-ink-muted").children(projectName(snapshot, project.projectId)),
        overview &&
          managing &&
          h.code.class("basis-full text-xs text-ink-muted").children(project.projectId),
      ),
    body(),
    overview &&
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

function view(
  h: Html.H<Message>,
  model: Model,
  result: AsyncResult.AsyncResult<Snapshot | null, ProjectError>,
) {
  const { edit } = model;
  const denied = edit._tag === "Denied" || AsyncResult.isFailure(result);
  const snapshot = denied ? null : snapshotOf(result);
  const project = snapshot?.projects.find((p) => p.projectId === model.projectId);

  const creating = model.page._tag === "Create";
  const savingCreation = creating && (edit._tag === "Saving" || edit._tag === "Waiting");
  const waitingForCreation = !denied && model.page._tag === "Create" && edit._tag === "Waiting";
  const populated = !creating && snapshot !== null && snapshot.projects.length > 0;
  const centered = !snapshot || creating || (!populated && model.page._tag === "Browse");

  return h.div
    .class(
      "flex-1 text-sm wrap-anywhere " +
        (populated ? "md:grid md:grid-cols-[18rem_minmax(0,1fr)]" : "flex flex-col"),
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
                  ? loading(h, "Loading projects…")
                  : "Can't reach the hub. Reconnecting…"),
              !denied &&
                Edit.match(edit, {
                  Denied: () => null,
                  Idle: () => null,
                  Problem: ({ text }) => text,
                  Uploading: () => "Reading image…",
                  Arranged: () => "Updating projects…",
                  Saving: () => (creating ? loading(h, "Creating project…") : "Saving changes…"),
                  Unknown: () =>
                    "The hub didn't confirm the change. Retry before leaving this page to check whether it was saved.",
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
          edit._tag === "Unknown" &&
            snapshot !== null &&
            h.button
              .class(action)
              .on("click", Message.Submit({ command: edit.command }))
              .children("Retry"),
          waitingForCreation
            ? h.button.class(action).on("click", Message.Cancel()).children("Back to projects")
            : snapshot && !savingCreation && workspace(h, model, project, snapshot),
        ),
    );
}

function nextLink(owner: string, projectId: string, keys: readonly string[]) {
  const [key, ...selected] = keys;

  if (key === undefined) {
    return null;
  }

  return {
    change: { ...closed, projectId, selected, linking: true, edit: Edit.Saving() },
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
  const creating = model.page._tag === "Create";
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

function directoryEdit({
  page,
  projectId,
  groupId,
  icon,
  color,
  name,
}: Model): DirectoryChange | null {
  if (page._tag === "Appearance" && projectId) {
    return { _tag: "SetAppearance", projectId, revision: page.revision, groupId, icon };
  }

  if (page._tag !== "Group") {
    return null;
  }

  const group = { name: name.trim(), color, icon };

  return page.original
    ? { _tag: "EditGroup", ...group, id: page.original.id, revision: page.original.revision }
    : { _tag: "CreateGroup", ...group };
}

function directoryFailure({ reason }: ProjectError) {
  if (reason === "Conflict") {
    return "A group with this name already exists or the settings changed. Check the name or reopen the latest settings.";
  }

  if (reason === "Invalid") {
    return "Check the name and icon and try again.";
  }

  return "Couldn’t confirm this change. Reload to check whether it was saved.";
}

export const Projects = Html.component({
  name: "Projects",
  props: Schema.Struct({
    owner: Schema.String,
    slower: Schema.optionalKey(Schema.Boolean),
    groups: Schema.optionalKey(Schema.Boolean),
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
              slower:
                props.slower === true &&
                model.edit._tag !== "Arranged" &&
                model.edit._tag !== "Waiting" &&
                model.edit._tag !== "Conflict",
            },
      onChange: () => Message.Received(),
    },
  },
})
  .make({
    init: ($) =>
      $.set($.props.groups ? { ...initial, page: Page.Groups() } : initial).run(focusHeading),
    update: {
      OpenedHistory: ($) => $.evolve({ screen: "History" }),
      ClosedHistory: ($) =>
        $.evolve({ screen: "Returning", visit: $.model.visit + 1 }).run(focusHeading),
      SearchConfirmed: ($) => $.model,
      Received: ($) => {
        const snapshot = snapshotOf($.queries.projects);
        const { projectId, edit, page } = $.model;

        if (!snapshot) {
          return $.evolve({ screen: "Projects" });
        }

        const selected = snapshot.projects.find((p) => p.projectId === projectId);

        const progress =
          edit._tag === "Waiting"
            ? saved(snapshot, edit.receipt)
            : edit._tag === "Arranged" && snapshot.directory.revision >= edit.revision
              ? Edit.Saved()
              : edit;

        if (page._tag === "Create") {
          if (edit._tag === "Waiting" && progress._tag === "Saved") {
            const next = afterSave($.props.owner, $.model, edit.receipt.projectId, progress);

            return $.evolve(next.change).run(next.request);
          }

          return $.evolve({
            projectId: selected?.projectId ?? snapshot.projects[0]?.projectId ?? null,
          });
        }

        if (page._tag === "Groups" || page._tag === "Group") {
          return $.evolve({
            projectId: selected?.projectId ?? snapshot.projects[0]?.projectId ?? null,
            edit: progress,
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
      Selected: ($, { projectId }) =>
        $.evolve({ ...closed, projectId, managing: false }).run(focusProject),
      Filtered: ($, { filter }) => $.evolve({ filter }),
      ToggledManagement: ($) =>
        $.evolve({ ...closed, managing: !$.model.managing }).run(focusProject),
      ToggledSidebar: ($) => $.evolve({ sidebar: !$.model.sidebar }),
      Confirm: ($, { confirm }) => $.evolve({ confirm }),
      ToggledGroup: ($, { id }) =>
        $.evolve({
          collapsed: $.model.collapsed.includes(id)
            ? $.model.collapsed.filter((item) => item !== id)
            : [...$.model.collapsed, id],
        }),
      SearchedIcons: ($, { text }) => $.evolve({ iconFilter: text }),
      ChangedIcon: ($, { icon }) => $.evolve({ icon, edit: Edit.Idle() }),
      PickedFile: ($, { files: [file] }) =>
        file ? $.evolve({ edit: Edit.Uploading() }).run(readIcon.make({ file })) : $.model,
      BadImage: ($) =>
        $.evolve({
          edit: Edit.Problem({
            text: "Choose a PNG, JPEG or WebP image under 5 MB that this browser can open.",
          }),
        }),
      ChoseGroup: ($, { id }) => $.evolve({ groupId: id }),
      Tinted: ($, { color }) => $.evolve({ color }),
      SaveDirectory: ($) => {
        const change = locked($.model) ? null : directoryEdit($.model);

        return change
          ? $.evolve({ edit: Edit.Saving() }).run(arrange.make({ owner: $.props.owner, change }))
          : $.model;
      },
      RemoveGroup: ($, { directoryRevision }) => {
        const { page } = $.model;

        if (page._tag !== "Group" || !page.original || !$.model.confirm || locked($.model)) {
          return $.model;
        }

        const { id, revision } = page.original;

        return $.evolve({ edit: Edit.Saving() }).run(
          arrange.make({
            owner: $.props.owner,
            change: { _tag: "DeleteGroup", id, revision, directoryRevision },
          }),
        );
      },
      FailedDirectory: ($, { error }) =>
        error.reason === "Denied"
          ? { ...initial, edit: Edit.Denied() }
          : $.evolve({
              visit: $.model.visit + 1,
              edit: Edit.Problem({
                text:
                  $.model.confirm && error.reason === "Conflict"
                    ? "Project settings changed. Cancel and check the group before deleting it."
                    : directoryFailure(error),
              }),
            }).run(focusStatus),
      SavedDirectory: ($, { revision }) => {
        const { groupId, collapsed, page } = $.model;
        const current = snapshotOf($.queries.projects);

        return $.evolve({
          ...closed,
          page: page._tag === "Group" ? Page.Groups() : Page.Browse(),
          collapsed:
            page._tag === "Appearance"
              ? collapsed.filter((id) => id !== (groupId ?? ""))
              : collapsed,
          filter: "",
          edit:
            current && current.directory.revision >= revision
              ? Edit.Saved()
              : Edit.Arranged({ revision }),
        }).run(focusProject);
      },
      SearchedRepos: ($, { text }) => $.evolve({ repoFilter: text }),
      ToggledCopies: ($, { linkId }) =>
        $.evolve({
          expanded: $.model.expanded.includes(linkId)
            ? $.model.expanded.filter((id) => id !== linkId)
            : [...$.model.expanded, linkId],
        }),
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

        const appearance = snapshotOf($.queries.projects)?.directory.appearances.find(
          (a) => a.projectId === project?.projectId,
        );

        const group = page._tag === "Group" ? page.original : null;

        return $.evolve({
          ...closed,
          page,
          icon: page._tag === "Appearance" ? (appearance?.icon ?? null) : (group?.icon ?? null),
          color: group?.color ?? null,
          groupId: appearance?.groupId ?? null,
          name: page._tag === "Rename" && project ? project.name : (group?.name ?? ""),
        }).run(focusProject);
      },
      InvalidJira: ($) => $.run(HtmlCommand.focus(jiraField, () => Component.noop)),
      Drafted: ($, { value }) =>
        $.evolve({ page: Page.Reference({ value }), confirm: false, edit: Edit.Idle() }),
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
        $.evolve({
          ...closed,
          page: $.model.page._tag === "Group" ? Page.Groups() : Page.Browse(),
        }).run(snapshotOf($.queries.projects) ? focusProject : focusStatus),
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
        const creating = $.model.page._tag === "Create";
        const snapshot = snapshotOf($.queries.projects);

        if (
          !creating &&
          snapshot &&
          !snapshot.projects.some((p) => p.projectId === receipt.projectId)
        ) {
          return $.evolve(afterRemoval(snapshot)).run(focusProject);
        }

        if (receipt.status === "Unchanged" && !$.model.linking) {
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

        if ($.model.linking && (error.reason === "Conflict" || error.reason === "Invalid")) {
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
