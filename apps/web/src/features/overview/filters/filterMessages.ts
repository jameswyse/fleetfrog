import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { FieldId, FilterChange } from "./filterFields.ts";

export const DateDraft = Schema.Struct({ field: FieldId, from: Schema.String, to: Schema.String });
export type DateDraft = typeof DateDraft.Type;

export const Message = UiSchema.TaggedEnum({
  ToggledRow: {},
  Closed: {},
  Escaped: {},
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
  ToggledDates: { field: FieldId },
  RebasedDates: { fields: Schema.Array(FieldId) },
  LeftDates: {},
  TypedDay: { end: Schema.Literals(["from", "to"]), day: Schema.String },
  AppliedDates: {},
  Folded: { folded: Schema.Boolean },
});
export type Message = typeof Message.Type;

export const firstChoice = Html.ref("First filter choice", "button");
export const problemText = Html.ref("Filter field problem", "p");
export const fieldInput = Html.ref("Filter field input", "input");
export const lastDayInput = Html.ref("Last day", "input");
export const customButton = Html.ref("Custom dates", "button");
