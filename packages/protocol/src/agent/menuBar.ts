import { Schema, Struct } from "effect";

import { ActiveAlert } from "../domain/alert.ts";
import { LimitResetKind, LimitTool, LimitWindow } from "../domain/limits.ts";

export const MenuBarWindow = Schema.Struct({
  name: Schema.String,
  usedPercent: LimitWindow.fields.usedPercent,
  resetsAt: LimitWindow.fields.resetsAt,
  pace: Schema.NullOr(
    Schema.Struct({
      passed: Schema.Finite,
      difference: Schema.Int,
      runsOutAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
});

export const MenuBarAlert = ActiveAlert.mapFields(Struct.pick(["id", "title", "detail", "path"]));

export const MenuBarReset = Schema.Struct({
  id: Schema.String,
  tool: LimitTool,
  kind: LimitResetKind,
  limits: Schema.NonEmptyArray(Schema.String),
  everyLimit: Schema.Boolean,
  nextResetAt: Schema.NullOr(Schema.DateTimeUtc),
});

export const MenuBarReading = Schema.Struct({
  dashboard: Schema.NullOr(Schema.String),
  alerts: Schema.Array(MenuBarAlert),
  resets: Schema.Array(MenuBarReset),
  limits: Schema.Array(
    Schema.Struct({
      tool: LimitTool,
      plan: Schema.NullOr(Schema.String),
      readAt: Schema.DateTimeUtc,
      windows: Schema.NonEmptyArray(MenuBarWindow),
    }),
  ),
});
export type MenuBarReading = typeof MenuBarReading.Type;
