import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { ProjectCommand, ProjectError, ProjectReceipt } from "@fleetfrog/protocol/projects";

import { Draft } from "./referenceDraft.ts";

export const Edit = UiSchema.TaggedEnum({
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

export const Page = UiSchema.TaggedEnum({
  Browse: {},
  Create: {},
  Import: {},
  Delete: { revision: ProjectReceipt.fields.revision },
  Rename: { revision: ProjectReceipt.fields.revision },
  LinkMany: {},
  Repository: { linkId: Schema.String, revision: ProjectReceipt.fields.revision },
  Reference: { value: Draft },
});

export const Model = Schema.Struct({
  location: Schema.Struct(LocationInput),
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
  menu: Schema.Boolean,
  confirm: Schema.Boolean,
  managing: Schema.Boolean,
  partial: Schema.Boolean,
  selected: Schema.Array(Schema.String),
  importing: Schema.Boolean,
  copied: Schema.String,
  edit: Edit,
  slower: Schema.Boolean,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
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
  Opened: { page: Page },
  ToggledSidebar: {},
  ToggledManagement: {},
  Menu: { open: Schema.Boolean },
  Confirm: { confirm: Schema.Boolean },
  Filtered: { filter: Schema.String },
  Checked: { key: Schema.String, checked: Schema.Boolean },
  Titled: { title: Schema.String },
  Copy: { path: Schema.String },
  Copied: { notice: Schema.String },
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
    model.edit._tag === "Saving" || model.edit._tag === "Waiting" || model.edit._tag === "Unknown"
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
