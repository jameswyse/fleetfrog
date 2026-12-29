import { Schema, Struct } from "effect";

import { ActiveAlert } from "../domain/alert.ts";
import { LimitTool, LimitWindow } from "../domain/limits.ts";

export const MenuBarWindow = Schema.Struct({
  minutes: LimitWindow.fields.minutes,
  model: LimitWindow.fields.name,
  usedPercent: LimitWindow.fields.usedPercent,
  resetsAt: LimitWindow.fields.resetsAt,
  pace: Schema.NullOr(
    Schema.Struct({
      passed: Schema.Finite,
      runsOutAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
});

export const MenuBarAlert = ActiveAlert.mapFields(Struct.pick(["id", "title", "detail", "path"]));

export const MenuBarReading = Schema.Struct({
  dashboard: Schema.NullOr(Schema.String),
  alerts: Schema.Array(MenuBarAlert),
  limits: Schema.Array(
    Schema.Struct({
      tool: LimitTool,
      plan: Schema.NullOr(Schema.String),
      readAt: Schema.DateTimeUtc,
      checking: Schema.Boolean,
      windows: Schema.NonEmptyArray(MenuBarWindow),
    }),
  ),
});
export type MenuBarReading = typeof MenuBarReading.Type;
