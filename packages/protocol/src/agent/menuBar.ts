import { Schema } from "effect";

import { LimitTool, LimitWindow } from "../domain/limits.ts";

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

export const MenuBarReading = Schema.Struct({
  dashboard: Schema.NullOr(Schema.String),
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
