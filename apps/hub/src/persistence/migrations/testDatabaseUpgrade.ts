import { Effect, Layer } from "effect";
import { Migrator } from "effect/sql";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { DisposableClient, migrate } from "../database.ts";
import { migrations } from "./migrations.ts";

import type { SqlClient } from "effect/sql";

import type { FleetView, ProjectsView } from "@fleetfrog/protocol/domain/preferences";

export const upgradedFleetView: FleetView = {
  showStats: false,
  sort: null,
  compact: false,
  grouped: true,
  hideEmptyGroups: false,
  hiddenColumns: ["network", "temperature", "status"],
  columnOrder: [],
};

export const upgradedProjectsView: ProjectsView = {
  sort: { by: "name", descending: false },
  compact: true,
  grouped: true,
  hideEmptyGroups: false,
  hiddenColumns: [],
  columnOrder: [],
};

export function upgradedTestDatabase<E>(
  firstNewMigration: string,
  seedOldSchema: Effect.Effect<void, E, SqlClient.SqlClient>,
  allMigrations: Parameters<typeof Migrator.fromRecord>[0] = migrations,
) {
  const oldMigrations = Object.fromEntries(
    Object.entries(migrations).filter(([name]) => name < firstNewMigration),
  );

  return Layer.effectDiscard(
    Effect.gen(function* () {
      yield* migrate({ loader: Migrator.fromRecord(oldMigrations) });
      yield* seedOldSchema;
      yield* migrate({ loader: Migrator.fromRecord(allMigrations) });
    }),
  ).pipe(Layer.provideMerge(DisposableClient), Layer.merge(ChangeNotices.layer));
}
