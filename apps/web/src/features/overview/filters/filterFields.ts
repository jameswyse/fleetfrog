import { Schema, Struct } from "effect";
import {
  Archive,
  BookOpen,
  Bot,
  Box,
  CalendarDays,
  CircleAlert,
  CircleArrowUp,
  CircleCheck,
  FilePen,
  Folder,
  FolderGit2,
  FolderKanban,
  GitBranch,
  Layers,
  Monitor,
  Pin,
  Server,
  Shapes,
  TriangleAlert,
  Users,
  type IconNode,
} from "lucide";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { Count } from "@fleetfrog/protocol/domain/count";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { FilePath } from "@fleetfrog/protocol/domain/history";

import { formatDate, formatDates, SessionPeriod } from "../../sessions/sessionDates.ts";

export const FieldId = Schema.Literals([
  "active",
  "archived",
  "attention",
  "branch",
  "condition",
  "connection",
  "file",
  "folder",
  "group",
  "kind",
  "machine",
  "model",
  "outcome",
  "period",
  "person",
  "author",
  "pinned",
  "problems",
  "project",
  "provider",
  "repository",
  "saved",
  "skills",
  "state",
  "status",
  "type",
  "updates",
]);
export type FieldId = typeof FieldId.Type;

export const fieldNames = {
  active: { label: "Active", icon: CalendarDays },
  archived: { label: "Archived", icon: Archive },
  attention: { label: "Needs attention", icon: TriangleAlert },
  branch: { label: "Branch", icon: GitBranch },
  condition: { label: "Condition", icon: CircleAlert },
  connection: { label: "Connection", icon: Server },
  file: { label: "Edited file", icon: FilePen },
  folder: { label: "Folder", icon: Folder },
  group: { label: "Group", icon: Layers },
  kind: { label: "Kind", icon: Shapes },
  machine: { label: "Machine", icon: Monitor },
  model: { label: "Model", icon: Box },
  outcome: { label: "Outcome", icon: CircleCheck },
  period: { label: "Period", icon: CalendarDays },
  author: { label: "Saved by", icon: Users },
  pinned: { label: "Pinned", icon: Pin },
  person: { label: "Person", icon: Users },
  problems: { label: "Problems only", icon: TriangleAlert },
  updates: { label: "Updates only", icon: CircleArrowUp },
  project: { label: "Project", icon: FolderKanban },
  provider: { label: "Provider", icon: Bot },
  repository: { label: "Repository", icon: FolderGit2 },
  saved: { label: "Saved", icon: CalendarDays },
  skills: { label: "Skills", icon: BookOpen },
  state: { label: "State", icon: GitBranch },
  status: { label: "Status", icon: CircleAlert },
  type: { label: "Type", icon: Shapes },
} satisfies Record<FieldId, { readonly label: string; readonly icon: IconNode }>;

const FilterPeriod = Schema.Literals([...SessionPeriod.literals, "quarter"]);
export type FilterPeriod = typeof FilterPeriod.Type;

export const periodNames = {
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
  quarter: "Last 90 days",
} satisfies Record<FilterPeriod, string>;

const Picture = Schema.Union([
  Machine.mapFields(Struct.pick(["id", "customIcon", "info"])),
  Schema.NullOr(Schema.String),
]);
export type FilterPicture = typeof Picture.Type;

const Named = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  picture: Schema.optional(Picture),
});

const Counted = Schema.NullOr(Count);

const StateSymbol = Schema.Struct({ text: Schema.String, className: Schema.String });
export type FilterSymbol = typeof StateSymbol.Type;

export const FilterOption = Schema.Struct({
  ...Named.fields,
  count: Counted,
  symbol: Schema.optional(StateSymbol),
  isDefault: Schema.optionalKey(Schema.Boolean),
});
export type FilterOption = typeof FilterOption.Type;

export const FilterDates = Schema.Struct({
  period: Schema.optional(FilterPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
});
export type FilterDates = typeof FilterDates.Type;

const ChoicesField = Schema.Struct({
  kind: Schema.tag("choices"),
  id: FieldId,
  options: Schema.Array(FilterOption),
  chosen: Schema.Array(Named),
  finder: Schema.Boolean,
  loading: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  single: Schema.Boolean,
  shortcuts: Schema.NullOr(Schema.Struct({ allCount: Counted })),
});
export type ChoicesField = typeof ChoicesField.Type;

export const DatesField = Schema.Struct({
  kind: Schema.tag("dates"),
  id: FieldId,
  periods: Schema.Array(FilterPeriod),
  dates: FilterDates,
  daysShown: Schema.Struct(Struct.pick(FilterDates.fields, ["from", "to"])),
  bounds: Schema.NullOr(Schema.Struct({ first: CalendarDay, last: CalendarDay })),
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
  chosen: Schema.Array(
    Schema.Struct({ key: Schema.String, label: Schema.String, name: Schema.String }),
  ),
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
  readonly picture?: FilterPicture | undefined;
  readonly editable: boolean;
  readonly removal: FilterChange;
}

const shownParts = 3;

export function endOf(path: string) {
  const parts = path.split("/");

  return parts.length > shownParts ? `…/${parts.slice(-2).join("/")}` : path;
}

export function customLabel({ from, to }: FilterDates) {
  if (from === undefined && to === undefined) {
    return null;
  }

  if (from === undefined || to === undefined) {
    return from === undefined ? `To ${formatDate(to ?? "")}` : `From ${formatDate(from)}`;
  }

  return formatDates(from, to);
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
      return filter.chosen.map(({ key, label, picture }) => ({
        picture,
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
      return filter.chosen.map(({ key, label, name }) => ({
        key: `${field}-${key}`,
        field,
        label,
        name,
        editable: false,
        removal: { kind: "chose", key },
      }));

    default: {
      const _exhaustive: never = filter;

      return _exhaustive;
    }
  }
}
