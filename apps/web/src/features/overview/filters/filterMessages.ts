import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { FieldId, FilterChange } from "./filterFields.ts";

export const Message = UiSchema.TaggedEnum({
  ToggledRow: {},
  Closed: {},
  OpenedField: { field: FieldId },
  LeftField: { field: FieldId },
  LeftPanel: {},
  Changed: { field: FieldId, change: FilterChange },
  Removed: { field: FieldId, change: FilterChange },
  Cleared: {},
  Found: { find: Schema.String },
  ClearedFind: {},
  TypedPath: { path: Schema.String },
  EnteredPath: { field: FieldId, path: Schema.String },
  Folded: { folded: Schema.Boolean },
});
export type Message = typeof Message.Type;

export const firstChoice = Html.ref("First filter choice", "button");
export const problemText = Html.ref("Filter field problem", "p");
export const fieldInput = Html.ref("Filter field input", "input");
