import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { AutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { BackupPolicy } from "@fleetfrog/protocol/domain/backup";
import { CleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { SetPrices } from "@fleetfrog/protocol/domain/modelPrices";
import { PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { Preferences } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { RunnerPrices } from "@fleetfrog/protocol/domain/runnerPrices";
import { BoatKey, ExeDevToken, FlyToken } from "@fleetfrog/protocol/domain/sandbox";
import { AuthSettings } from "@fleetfrog/protocol/domain/user";
import { LibrarySettings } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { BackupCheck, FolderSettings, StoredBackups } from "../backups/backupStore.ts";
import { GithubSettings } from "../github/githubStore.ts";
import { JsonColumn } from "../persistence/database.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { jsonColumns, sampledColumns, storedCopy } from "../persistence/testStoredColumns.ts";
import { SandboxKey } from "../sandboxes/sandboxConnections.ts";
import { TailscaleSettings } from "../tailscale/tailscaleStore.ts";
import stored from "./storedSettings.stored.json" with { type: "json" };

import type { Schema } from "effect";

const columns = {
  polling_json: JsonColumn(PollingSettings),
  auth_json: JsonColumn(AuthSettings),
  open_preferences_json: JsonColumn(Preferences),
  open_repository_layout_json: JsonColumn(RepositoryLayout),
  cleanup_json: JsonColumn(CleanupSettings),
  library_json: JsonColumn(LibrarySettings),
  backup_json: JsonColumn(StoredBackups),
  github_json: JsonColumn(GithubSettings),
  boat_json: JsonColumn(SandboxKey(BoatKey)),
  exe_dev_json: JsonColumn(SandboxKey(ExeDevToken)),
  fly_json: JsonColumn(SandboxKey(FlyToken)),
  tailscale_json: JsonColumn(TailscaleSettings),
  prices_json: JsonColumn(SetPrices),
  backup_check_json: JsonColumn(BackupCheck),
  automation_json: JsonColumn(AutomationSettings),
  runner_prices_json: JsonColumn(RunnerPrices),
  backup_folder_json: JsonColumn(FolderSettings),
  backup_policy_json: JsonColumn(BackupPolicy),
} satisfies Record<keyof typeof stored, Schema.Top>;

test("settings stored by earlier versions still decode", () => {
  assert.match(storedCopy(stored, columns), stored);
});

test(
  "the stored settings include every JSON column of the settings table",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* jsonColumns("settings"), sampledColumns(stored));
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
