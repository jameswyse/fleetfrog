import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import {
  ProjectDirectory,
  DirectoryGroup,
  DirectoryIcon,
  DirectoryReceipt,
  GroupColor,
} from "@fleetfrog/protocol/dashboard/projectDirectory";
import {
  ProjectSnapshot,
  ProjectCommand,
  ProjectError,
  ProjectReceipt,
} from "@fleetfrog/protocol/projects";

import { Draft } from "./referenceDraft.ts";

export const Snapshot = Schema.Struct({ ...ProjectSnapshot.fields, directory: ProjectDirectory });
export type Snapshot = typeof Snapshot.Type;

export const Edit = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  Unknown: { command: ProjectCommand },
  Waiting: { receipt: ProjectReceipt },
  Saved: {},
  Arranged: DirectoryReceipt.fields,
  Problem: { text: Schema.String },
  Uploading: {},
  Unchanged: {},
  Conflict: {},
  Invalid: {},
  Denied: {},
});

export const Page = UiSchema.TaggedEnum({
  Browse: {},
  Create: {},
  Groups: {},
  Group: { original: Schema.NullOr(DirectoryGroup) },
  Appearance: { revision: Schema.Int },
  Delete: { revision: ProjectReceipt.fields.revision },
  Rename: { revision: ProjectReceipt.fields.revision },
  LinkMany: {},
  Repository: { linkId: Schema.String, revision: ProjectReceipt.fields.revision },
  Reference: { value: Draft },
});

export const Model = Schema.Struct({
  projectId: Schema.NullOr(Schema.String),
  screen: Schema.Literals(["Projects", "History", "Returning"]),
  visit: Schema.Int,
  name: Schema.String,
  key: Schema.String,
  purpose: Schema.String,

  page: Page,
  title: Schema.String,
  filter: Schema.String,
  sidebar: Schema.Boolean,
  confirm: Schema.Boolean,
  managing: Schema.Boolean,
  partial: Schema.Boolean,
  expanded: Schema.Array(Schema.String),
  selected: Schema.Array(Schema.String),
  linking: Schema.Boolean,
  copied: Schema.String,
  edit: Edit,
  collapsed: Schema.Array(Schema.String),
  icon: DirectoryIcon,
  iconFilter: Schema.String,
  groupId: Schema.NullOr(Schema.String),
  color: Schema.NullOr(GroupColor),
  repoFilter: Schema.String,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Received: {},
  SearchConfirmed: {},
  ToggledGroup: { id: Schema.String },
  ChangedIcon: { icon: DirectoryIcon },
  SearchedIcons: { text: Schema.String },
  PickedFile: { files: Schema.Array(Schema.instanceOf(File)) },
  BadImage: {},
  ChoseGroup: { id: Schema.NullOr(Schema.String) },
  Tinted: { color: Schema.NullOr(GroupColor) },
  SearchedRepos: { text: Schema.String },
  SavedDirectory: DirectoryReceipt.fields,
  FailedDirectory: { error: ProjectError },
  SaveDirectory: {},
  RemoveGroup: { directoryRevision: Schema.Int },
  Selected: { projectId: Schema.String },
  OpenedHistory: {},
  ClosedHistory: {},
  Named: { name: Schema.String },
  Picked: { key: Schema.String },
  Described: { purpose: Schema.String },
  Opened: { page: Page },
  ToggledSidebar: {},
  ToggledManagement: {},
  Confirm: { confirm: Schema.Boolean },
  Filtered: { filter: Schema.String },
  ToggledCopies: { linkId: Schema.String },
  Checked: { key: Schema.String, checked: Schema.Boolean },
  Titled: { title: Schema.String },
  Copy: { path: Schema.String },
  Copied: { notice: Schema.String },
  InvalidJira: {},
  Drafted: { value: Draft },

  Correct: { linkId: Schema.String },
  Cancel: {},
  LinkSelected: {},
  Submit: { command: ProjectCommand },
  Committed: { receipt: ProjectReceipt },
  Failed: { command: ProjectCommand, error: ProjectError },
});
export type Message = typeof Message.Type;

export function locked(model: Model) {
  return (
    model.edit._tag === "Uploading" ||
    model.edit._tag === "Arranged" ||
    model.edit._tag === "Saving" ||
    model.edit._tag === "Waiting" ||
    model.edit._tag === "Unknown"
  );
}

export function editing(model: Model) {
  return model.page._tag !== "Browse";
}

export const action =
  "min-h-9 rounded-md px-2.5 font-medium text-accent-text hover:bg-accent-soft disabled:opacity-60 inline-flex items-center justify-center gap-1.5";

export const subtle =
  "inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-accent-soft hover:text-accent-text disabled:opacity-50";

export const primary =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-md bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 aria-disabled:opacity-60";

export const input =
  "mt-1 block min-h-9 w-full rounded-md border border-ink-muted bg-surface px-2.5 text-base sm:text-sm";
