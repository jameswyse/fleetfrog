import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { setUpOwner } from "../../tools/e2e/environment.ts";
import { startStorage } from "./bucket.ts";
import { step, temporaryInstallations } from "./installation.ts";
import { bundleWithAnotherMigration } from "./newerVersion.ts";
import {
  checkOrchard,
  createSetUpCode,
  machineConnects,
  mlDsaFingerprint,
  pairMachine,
  plantOrchard,
  recoverOwner,
} from "./orchard.ts";
import { composeFileWithPostgres17 } from "./postgres17.ts";

import type { Installation } from "./installation.ts";

const [image] = process.argv.slice(2);

if (image === undefined) {
  throw new Error("Name the hub image to test, such as pnpm test:compose fleetfrog-hub:test.");
}

function refusalOf({ compose }: Installation, command: string, input?: Uint8Array) {
  try {
    compose(["run", "--rm", "-T", "hub", "sh", "-c", `${command} 2>&1`], input);
  } catch (error) {
    assert(error instanceof Error && "stdout" in error);

    return String(error.stdout);
  }

  throw new Error(`${command} went ahead`);
}

const query = ({ compose }: Installation, statement: string) =>
  compose(["exec", "-T", "postgres", "psql", "-U", "fleetfrog", "-c", statement]);

const { directory, install } = await temporaryInstallations();

await step("PostgreSQL refused a volume from version 17 and kept its data", () => {
  const startDatabase = ["up", "--detach", "--wait", "--wait-timeout", "60", "postgres"];
  const psql = ["exec", "-T", "postgres", "psql", "-U", "fleetfrog", "-c"];
  const earlier = install("earlier", image, { composeFile: composeFileWithPostgres17(directory) });
  earlier.compose(startDatabase);
  earlier.compose([...psql, "create table kept()"]);
  earlier.compose(["down"]);

  const current = install("earlier", image);
  assert.throws(() => current.compose(startDatabase));
  assert.match(
    String(current.compose(["logs", "postgres"])),
    /there appears to be PostgreSQL data/,
  );
  current.compose(["down"]);

  earlier.compose(startDatabase);
  earlier.compose([...psql, "table kept"]);
  earlier.compose(["down", "--volumes"]);
});

const hub = install("fresh", image);

await step("The hub started on an empty database", hub.start);

const orchard = await step(
  "Its owner set up an account and saved a project and Library files",
  () => plantOrchard(hub),
);

await using machine = await pairMachine(hub, orchard, directory);
await step("A machine paired and connected", () => machineConnects(hub, orchard));

for (const [service, revision] of [
  ["hub", 1],
  ["postgres", 2],
] as const) {
  hub.kill(service);
  await step(`The installation recovered from a killed ${service}`, async () => {
    await hub.start();
    await checkOrchard(hub, orchard, revision);
    await machineConnects(hub, orchard);
  });
}

const ageTrash = (change: string) => {
  for (const table of ["library_items", "library_versions"]) {
    query(hub, `update hub.${table} set trashed_at = trashed_at ${change}`);
  }
};

const { backup, setUpCode } = await step("The running installation was backed up", () => {
  ageTrash("- interval '31 days'");
  query(
    hub,
    `update hub.settings set automation_json = '{"updateAgents":true,"emptyTrashDays":7}'`,
  );

  const saved = {
    setUpCode: createSetUpCode(hub),
    backup: hub.compose(["exec", "-T", "hub", "fleetfrog-hub", "backup"]),
  };

  ageTrash("+ interval '31 days'");

  return saved;
});

const bucket = startStorage(hub, orchard);

const encrypted = await step(
  "An encrypted backup in a bucket replaced only the older one",
  async () => {
    await bucket.save();
    const [first] = bucket.files();
    assert(first !== undefined && first.endsWith(".tar"));

    bucket.write("garden/notes.txt");
    const checkedBefore = await bucket.lastCheck();
    const key = await bucket.encrypt();
    await bucket.backUpAgain();
    const files = bucket.files();
    assert.equal(files.length, 2);
    assert(files.includes("garden/notes.txt") && !files.includes(first));

    const file = bucket.read(files.find((name) => name.endsWith(".tar.age")));
    assert(!file.includes("database.dump"));

    assert.notDeepEqual(await bucket.lastCheck(), checkedBefore);

    return { key, file };
  },
);

await step("A hub killed during an upload removed it, and the next backup worked", async () => {
  const before = bucket.files();
  await using library = bucket.growLibrary();
  await bucket.uploading();
  hub.kill("hub");
  assert(bucket.unfinishedUploads() > 0, "The upload finished before the hub was killed");

  await hub.start();
  await bucket.interrupted();
  assert.equal(bucket.unfinishedUploads(), 0);
  assert.deepEqual(bucket.files(), before);
  library.shrink();
  await bucket.backUpAgain();
});

await step("A backup that couldn't be read back left the older one in place", async () => {
  const older = bucket.files().find((name) => name.endsWith(".tar.age"));
  assert.match(String(await bucket.refuseUnreadableBackup()), /couldn't read the backup back/);
  assert(older !== undefined && bucket.files().includes(older));

  await bucket.backUpAgain();
  assert.equal(bucket.files().filter((name) => name.includes(".tar")).length, 1);
});

bucket.remove();

const newer = install("fresh", image, { bundle: bundleWithAnotherMigration(image) });
const pausedDump = path.join(directory, "pg_dump");
writeFileSync(
  pausedDump,
  `#!/bin/sh
for option do
  case "$option" in --file=*) echo incomplete > "\${option#--file=}" ;; esac
done
touch /tmp/copying
exec sleep 180
`,
  { mode: 0o755 },
);

function pauseDuringDump() {
  newer.compose(["up", "--no-start", "--force-recreate", "--no-deps", "hub"]);
  newer.compose(["cp", pausedDump, "hub:/usr/local/bin/pg_dump"]);
  newer.compose(["start", "hub"]);
  newer.compose([
    "exec",
    "-T",
    "hub",
    "timeout",
    "60",
    "sh",
    "-c",
    "until test -f /tmp/copying; do sleep 0.1; done",
  ]);
}

await step("A hub killed during a foreground copy left the database unchanged", () => {
  hub.compose(["stop", "hub"]);
  hub.compose(["exec", "-d", "postgres", "psql", "-U", "fleetfrog", "-c", "select pg_sleep(180)"]);
  pauseDuringDump();
  newer.kill("hub");
  assert.doesNotMatch(
    String(query(hub, "select max(migration_id) from hub.effect_sql_migrations")),
    /9999/,
  );
  query(
    hub,
    "select pg_terminate_backend(pid, 5000) from pg_stat_activity where query = 'select pg_sleep(180)'",
  );
});

await step(
  "The next start saved a fresh copy and served requests while writing the dump",
  async () => {
    query(hub, "create table hub.before_upgrade as select 1 as saved");
    pauseDuringDump();
    await newer.start();
    await checkOrchard(newer, orchard, 3);
    query(newer, "update hub.before_upgrade set saved = 2");
    assert.match(String(query(newer, "select datname from pg_database")), /fleetfrog_upgrade_/);
    newer.kill("hub");
  },
);

await step("The older version refused that database, then went back to the copy", async () => {
  hub.compose(["stop", "hub"]);
  assert.match(refusalOf(hub, "node dist/main.mjs"), /fleetfrog-hub undo-upgrade/);
  hub.compose(["run", "--rm", "hub", "fleetfrog-hub", "undo-upgrade"]);
  assert.match(String(query(hub, "table hub.before_upgrade")), /\n\s*1\n/);
  assert.doesNotMatch(String(query(hub, "select datname from pg_database")), /fleetfrog_upgrade_/);
  await hub.start();
  assert.doesNotMatch(
    String(hub.compose(["exec", "-T", "hub", "ls", "/data/before-upgrade"])),
    /partial/,
  );
  await checkOrchard(hub, { ...orchard, cookie: await recoverOwner(hub) }, 3);
});

hub.compose(["down"]);

const restored = install("restored", image);
const restore = ["fleetfrog-hub", "restore"];

const signedInAgain = await step("A second installation restored the backup", async () => {
  restored.compose(["run", "--rm", "-T", "hub", ...restore], backup);
  await restored.start();
  await assert.rejects(
    setUpOwner(restored.url, setUpCode),
    "A set-up code in the backup still works",
  );
  const signedIn = { ...orchard, cookie: await recoverOwner(restored) };
  await checkOrchard(restored, signedIn, 3);
  assert.match(
    String(query(restored, "select automation_json from hub.settings")),
    /"emptyTrashDays": null/,
    "The repos trash would be emptied after a restore",
  );
  await machineConnects(restored, signedIn);

  return signedIn;
});

await step(
  "A machine reconnected to a restored hub that made a new ML-DSA certificate, then used it",
  async () => {
    const earlier = mlDsaFingerprint(restored);
    const before = machine.p256Connections();

    restored.compose(["stop", "hub"]);
    restored.compose(["run", "--rm", "hub", "sh", "-c", "rm /data/agent-tls/ml-dsa-65-*"]);
    await restored.start();
    await machineConnects(restored, signedInAgain);
    assert.notEqual(mlDsaFingerprint(restored), earlier);
    await machine.learns(mlDsaFingerprint(restored));
    const used = machine.p256Connections();
    assert(used > before);

    await machine.reconnect();
    assert.equal(machine.p256Connections(), used);
  },
);

await step("A restore replaced nothing until it was told to", async () => {
  const refusal = () => refusalOf(restored, restore.join(" "), backup);

  const backupId = () =>
    restored.compose(["exec", "-T", "hub", "cat", "/data/backup-id"]).toString();

  assert.match(refusal(), /Stop the hub/);

  restored.compose(["stop", "hub"]);
  assert.match(refusal(), /already has people/);
  await restored.start();
  await checkOrchard(restored, signedInAgain, 4);
  const idBefore = backupId();

  restored.compose(["stop", "hub"]);
  query(restored, "drop schema hub, runner cascade");
  assert.match(refusal(), /already holds a Library/);

  const replace = [...restore, "--replace"];
  assert.match(refusalOf(restored, replace.join(" "), encrypted.file), /this backup is encrypted/);

  const withKey = ["--env", `FLEETFROG_BACKUP_KEY=${encrypted.key}`];
  const replacing = ["run", "--rm", "-T", ...withKey, "hub", ...replace];
  assert.match(
    restored.compose(replacing, encrypted.file).toString(),
    /never deletes the backups that are already there/,
  );
  await restored.start();
  await checkOrchard(restored, { ...orchard, cookie: await recoverOwner(restored) }, 3);
  assert.notEqual(backupId(), idBefore, "The hub would delete backups made before the restore");
});
