import { Schema } from "effect";
import {
  Archive,
  Bot,
  CalendarDays,
  FilePen,
  Folder,
  FolderKanban,
  Layers,
  Monitor,
  Shapes,
  type IconNode,
} from "lucide";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { Count } from "@fleetfrog/protocol/domain/count";
import { FilePath } from "@fleetfrog/protocol/domain/history";

import { formatDate, SessionPeriod } from "../../sessions/sessionDates.ts";

export const FieldId = Schema.Literals([
  "active",
  "archived",
  "file",
  "folder",
  "group",
  "machine",
  "project",
  "provider",
  "saved",
  "type",
]);
export type FieldId = typeof FieldId.Type;

export const fieldNames = {
  active: { label: "Active", icon: CalendarDays },
  archived: { label: "Archived", icon: Archive },
  file: { label: "Edited file", icon: FilePen },
  folder: { label: "Folder", icon: Folder },
  group: { label: "Group", icon: Layers },
  machine: { label: "Machine", icon: Monitor },
  project: { label: "Project", icon: FolderKanban },
  provider: { label: "Provider", icon: Bot },
  saved: { label: "Saved", icon: CalendarDays },
  type: { label: "Type", icon: Shapes },
} satisfies Record<FieldId, { readonly label: string; readonly icon: IconNode }>;

export const periodNames = {
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
} satisfies Record<SessionPeriod, string>;

const Named = Schema.Struct({ key: Schema.String, label: Schema.String });
const Counted = Schema.NullOr(Count);

export const FilterOption = Schema.Struct({ ...Named.fields, count: Counted });
export type FilterOption = typeof FilterOption.Type;

export const FilterDates = Schema.Struct({
  period: Schema.optional(SessionPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
});
export type FilterDates = typeof FilterDates.Type;

const ChoicesField = Schema.Struct({
  kind: Schema.tag("choices"),
  id: FieldId,
  options: Schema.Array(FilterOption),
  chosen: Schema.Array(Named),
  single: Schema.Boolean,
  shortcuts: Schema.NullOr(Schema.Struct({ allCount: Counted })),
});
export type ChoicesField = typeof ChoicesField.Type;

const DatesField = Schema.Struct({
  kind: Schema.tag("dates"),
  id: FieldId,
  dates: FilterDates,
});
export type DatesField = typeof DatesField.Type;

const FileField = Schema.Struct({
  kind: Schema.tag("file"),
  id: FieldId,
  path: Schema.NullOr(FilePath),
});
export type FileField = typeof FileField.Type;

const SwitchField = Schema.Struct({
  kind: Schema.tag("switch"),
  id: FieldId,
  on: Schema.Boolean,
  count: Counted,
});
export type SwitchField = typeof SwitchField.Type;

const LinkedField = Schema.Struct({
  kind: Schema.tag("linked"),
  id: FieldId,
  path: Schema.String,
});

export const FilterField = Schema.Union([
  ChoicesField,
  DatesField,
  FileField,
  SwitchField,
  LinkedField,
]);
export type FilterField = typeof FilterField.Type;

export const FilterChange = Schema.Union([
  Schema.Struct({ kind: Schema.tag("chose"), key: Schema.String }),
  Schema.Struct({ kind: Schema.tag("dated"), dates: FilterDates }),
  Schema.Struct({ kind: Schema.tag("filed"), path: Schema.NullOr(FilePath) }),
  Schema.Struct({ kind: Schema.tag("switched"), on: Schema.Boolean }),
]);
export type FilterChange = typeof FilterChange.Type;

export interface ActiveFilter {
  readonly key: string;
  readonly field: FieldId;
  readonly label: string;
  readonly name: string;
  readonly editable: boolean;
  readonly removal: FilterChange;
}

const shownParts = 3;

function endOf(path: string) {
  const parts = path.split("/");

  return parts.length > shownParts ? `…/${parts.slice(-2).join("/")}` : path;
}

function chosenDates({ period, from, to }: FilterDates) {
  if (period !== undefined) {
    return [{ key: "period", label: periodNames[period], rest: {} }];
  }

  return [
    ...(from === undefined
      ? []
      : [{ key: "from", label: `From ${formatDate(from)}`, rest: { to } }]),
    ...(to === undefined ? [] : [{ key: "to", label: `To ${formatDate(to)}`, rest: { from } }]),
  ];
}

export function activeFilters(filter: FilterField): ReadonlyArray<ActiveFilter> {
  const { id: field } = filter;

  switch (filter.kind) {
    case "choices":
      return filter.chosen.map(({ key, label }) => ({
        key: `${field}-${key}`,
        field,
        label,
        name: label,
        editable: true,
        removal: { kind: "chose", key },
      }));
    case "dates":
      return chosenDates(filter.dates).map(({ key, label, rest }) => ({
        key: `${field}-${key}`,
        field,
        label,
        name: label,
        editable: true,
        removal: { kind: "dated", dates: rest },
      }));
    case "file":
      return filter.path === null
        ? []
        : [
            {
              key: field,
              field,
              label: `Edited ${endOf(filter.path)}`,
              name: `Edited ${filter.path}`,
              editable: true,
              removal: { kind: "filed", path: null },
            },
          ];
    case "switch":
      return filter.on
        ? [
            {
              key: field,
              field,
              label: fieldNames[field].label,
              name: fieldNames[field].label,
              editable: false,
              removal: { kind: "switched", on: false },
            },
          ]
        : [];
    case "linked":
      return [
        {
          key: field,
          field,
          label: `${fieldNames[field].label} ${endOf(filter.path)}`,
          name: `${fieldNames[field].label} ${filter.path}`,
          editable: false,
          removal: { kind: "switched", on: false },
        },
      ];

    default: {
      const _exhaustive: never = filter;

      return _exhaustive;
    }
  }
}
