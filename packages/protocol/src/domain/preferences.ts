import { Schema } from "effect";

export const ColorScheme = Schema.Literals(["system", "light", "dark"]);
export type ColorScheme = typeof ColorScheme.Type;

export const fleetColumns = ["status", "cpu", "memory", "disk", "repositories"] as const;
export const FleetColumn = Schema.Literals(fleetColumns);
export type FleetColumn = typeof FleetColumn.Type;

export const FleetSort = Schema.Struct({
  by: Schema.Literals(["name", ...fleetColumns]),
  descending: Schema.Boolean,
});
export type FleetSort = typeof FleetSort.Type;

export const FleetView = Schema.Struct({
  sort: Schema.NullOr(FleetSort),
  compact: Schema.Boolean,
  grouped: Schema.Boolean,
  hideEmptyGroups: Schema.Boolean,
  hiddenColumns: Schema.Array(FleetColumn),
});
export type FleetView = typeof FleetView.Type;

export const defaultFleetView: FleetView = {
  sort: null,
  compact: false,
  grouped: true,
  hideEmptyGroups: false,
  hiddenColumns: [],
};

export const Preferences = Schema.Struct({
  colorScheme: ColorScheme,
  blurPersonal: Schema.Boolean,
  fleet: FleetView,
});
export type Preferences = typeof Preferences.Type;

export const defaultPreferences: Preferences = {
  colorScheme: "system",
  blurPersonal: false,
  fleet: defaultFleetView,
};
