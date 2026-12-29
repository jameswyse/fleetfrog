import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { ClientError } from "#/rpc/OwnerClient.ts";
import {
  ProjectDirectory,
  DirectoryIcon,
  DirectoryReceipt,
  DirectoryChange,
} from "@fleetfrog/protocol/dashboard/projectDirectory";
import { ProjectSnapshot, ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";

import { GroupSet } from "../groups/groupCommands.ts";
import { OverviewRoute, ProjectsRoute } from "./projectSelection.ts";
import { Draft } from "./referenceDraft.ts";

export const Snapshot = Schema.Struct({ ...ProjectSnapshot.fields, directory: ProjectDirectory });
export type Snapshot = typeof Snapshot.Type;

export const ProjectWrite = Schema.Struct({
  command: ProjectCommand,
  remaining: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ProjectWrite = typeof ProjectWrite.Type;

export const Edit = UiSchema.TaggedEnum({
  Idle: {},
  PartialLinks: {},
  Saving: {},
  Retryable: {
    write: ProjectWrite,
    reason: Schema.Literals(["Unavailable", "ProjectNotVisible"]),
  },
  PartialDetails: { text: Schema.String },
  Waiting: { receipt: ProjectReceipt, directoryRevision: Schema.optionalKey(Schema.Int) },
  Saved: {},
  Arranged: DirectoryReceipt.fields,
  Problem: { text: Schema.String },
  Uploading: {},
  Unchanged: {},
  Conflict: {},
  Invalid: {},
  Denied: { saved: Schema.NullOr(Schema.Literals(["Created", "Renamed"])) },
});

export const EditorFeedback = Schema.Union([
  Edit.cases.Idle,
  Edit.cases.Problem,
  Edit.cases.Uploading,
]);

export const Page = UiSchema.TaggedEnum({
  Browse: {},
  Create: {
    groupId: Schema.NullOr(Schema.String),
    created: Schema.optionalKey(Schema.Struct({ receipt: ProjectReceipt, name: Schema.String })),
  },
  CreateSeveral: { groupId: Schema.NullOr(Schema.String) },
  Details: {
    revision: Schema.Int,
    originalName: Schema.String,
    appearanceRevision: Schema.Int,
    originalAppearance: Schema.NullOr(
      Schema.Struct({ icon: DirectoryIcon, groupId: Schema.NullOr(Schema.String) }),
    ),
  },
  Delete: { revision: ProjectReceipt.fields.revision },
  LinkMany: {},
  Repository: {
    key: Schema.String,
    title: Schema.String,
    purpose: Schema.String,
    linkId: Schema.String,
    revision: ProjectReceipt.fields.revision,
  },
  Reference: { value: Draft },
});

export type Page = typeof Page.Type;

export const Details = Schema.Struct({
  name: Schema.String,
  icon: DirectoryIcon,
  groupId: Schema.NullOr(Schema.String),
});

export const Submission = UiSchema.TaggedEnum({
  Details: Details.fields,
  Directory: { change: DirectoryChange },
  Links: { keys: Schema.Array(Schema.String) },
  Project: { command: ProjectCommand },
});

export const Model = Schema.Struct({
  previewGroups: Schema.NullOr(GroupSet),
  target: Schema.NullOr(Schema.String),
  openedFrom: Schema.NullOr(Schema.String),
  fromList: Schema.Boolean,
  dirty: Schema.Boolean,
  page: Page,
  edit: Edit,
  pending: Schema.NullOr(
    Schema.Union([Submission.cases.Details, Submission.cases.Directory, Submission.cases.Links]),
  ),
  overview: OverviewRoute,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  PreviewedGroups: { groups: Schema.NullOr(GroupSet) },
  Received: {},
  ChangedRoute: { previous: ProjectsRoute },
  Opened: {
    page: Page,
    projectId: Schema.optionalKey(Schema.String),
    fromList: Schema.optionalKey(Schema.Boolean),
  },
  Cancelled: {},
  ChangedDraft: { dirty: Schema.Boolean },
  CreatingSeveral: {},
  RefusedSeveral: {},
  CreatedSeveral: {},
  Submitted: { submission: Submission },
  ChangedFeedback: { edit: EditorFeedback },
  Committed: { receipt: ProjectReceipt, orderedServices: Schema.Boolean },
  Failed: { ...ProjectWrite.fields, error: ClientError },
  SavedDirectory: { ...DirectoryReceipt.fields, receipt: Schema.optionalKey(ProjectReceipt) },
  FailedDirectory: { error: ClientError, receipt: Schema.optionalKey(ProjectReceipt) },
});
export type Message = typeof Message.Type;

export const EditorEvents = UiSchema.TaggedEnum({
  Cancelled: {},
  ChangedDraft: { dirty: Schema.Boolean },
  Submitted: { submission: Submission },
  ChangedFeedback: { edit: EditorFeedback },
});

export const editorProps = { snapshot: Schema.NullOr(Snapshot), blocked: Schema.Boolean };

export const closed = {
  previewGroups: null,
  target: null,
  openedFrom: null,
  fromList: false,
  dirty: false,
  page: Page.Browse(),
  pending: null,
  edit: Edit.Idle(),
};

export function locked(model: Pick<Model, "edit">) {
  return (
    model.edit._tag === "Uploading" ||
    model.edit._tag === "Arranged" ||
    model.edit._tag === "Saving" ||
    model.edit._tag === "Waiting" ||
    model.edit._tag === "Retryable"
  );
}

export function acceptsFeedback(model: Model) {
  return model.edit._tag === "Uploading" || !locked(model);
}

export function opensDialog(page: Page) {
  return page._tag !== "Browse";
}

export type EditorPage = Extract<Page, { readonly _tag: "LinkMany" | "Repository" | "Reference" }>;

export function isEditorPage(page: Page): page is EditorPage {
  return page._tag === "LinkMany" || page._tag === "Repository" || page._tag === "Reference";
}

export const action =
  "min-h-9 max-md:min-h-11 rounded-md px-2.5 font-medium text-accent-text hover:bg-accent-soft disabled:opacity-60 inline-flex items-center justify-center gap-1.5";

export const subtle =
  "inline-flex min-h-9 max-md:min-h-11 min-w-9 max-md:min-w-11 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-accent-soft hover:text-accent-text disabled:opacity-50";

export const primary =
  "inline-flex min-h-9 max-md:min-h-11 items-center justify-center gap-2 rounded-md bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 aria-disabled:opacity-60";

export const input =
  "mt-1 block min-h-9 max-md:min-h-11 w-full rounded-md border border-ink-muted bg-surface px-2.5 text-sm";
