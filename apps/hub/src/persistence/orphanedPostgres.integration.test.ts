import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

import { assert, test } from "ubqtest";

import { localDockerArgs } from "../../../../tools/database/localDockerArgs.ts";
import { ownerLabels, removeOrphanedPostgres } from "../../../../tools/database/ownedPostgres.ts";

const docker = localDockerArgs();
const linuxOnly = { skip: process.platform !== "linux" && "Linux only" };

const module = (name: string) =>
  JSON.stringify(new URL(`../../../../tools/database/${name}.ts`, import.meta.url).href);

function removeContainer(id: string) {
  spawnSync("docker", [...docker, "rm", "--force", "--volumes", id], { stdio: "ignore" });
}

function runPostgres(labels: ReadonlyArray<string>) {
  const id = execFileSync(
    "docker",
    [
      ...docker,
      "run",
      "--rm",
      "--detach",
      "--tmpfs",
      "/var/lib/postgresql",
      "--env",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      ...labels,
      "postgres:18",
    ],
    { encoding: "utf8" },
  ).trim();

  return {
    id,
    [Symbol.dispose]: () => removeContainer(id),
  };
}

function waitUntilReady(id: string) {
  execFileSync(
    "docker",
    [
      ...docker,
      "exec",
      id,
      "sh",
      "-c",
      "until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.1; done",
    ],
    { timeout: 30_000 },
  );
}

function isRunning(id: string) {
  const { status } = spawnSync("docker", [...docker, "inspect", id], { stdio: "ignore" });

  return status === 0;
}

async function startOwner() {
  const owner = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { startPostgres } from ${module("startPostgres")};
       console.log(startPostgres().id);
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );

  const output = await once(owner.stdout, "data");
  const database = String(output[0]).trim();

  return {
    database,
    kill: async () => {
      const exited = once(owner, "exit");
      owner.kill("SIGKILL");
      await exited;
    },
    [Symbol.dispose]: () => {
      owner.kill("SIGKILL");
      removeContainer(database);
    },
  };
}

const relabelled = (labels: ReadonlyArray<string>, name: string, value: string) =>
  labels.map((label) =>
    label.startsWith(`dev.fleetfrog.test-database.${name}=`)
      ? `dev.fleetfrog.test-database.${name}=${value}`
      : label,
  );

test("a test database goes once its process is killed and nothing uses it", linuxOnly, async () => {
  using owner = await startOwner();
  const { database } = owner;

  removeOrphanedPostgres(docker);
  assert.equal(isRunning(database), true, "its process is running");

  const client = spawn("docker", [
    ...docker,
    "exec",
    database,
    "psql",
    "-XAtU",
    "postgres",
    "-c",
    "select 'connected'",
    "-c",
    "select pg_sleep(60)",
  ]);

  await once(client.stdout, "data");
  await owner.kill();
  removeOrphanedPostgres(docker);
  assert.equal(isRunning(database), true, "a program is still connected");

  execFileSync("docker", [
    ...docker,
    "exec",
    database,
    "psql",
    "-XqU",
    "postgres",
    "-c",
    "select pg_terminate_backend(pid, 5000) from pg_stat_activity where query like '%pg_sleep%' and pid <> pg_backend_pid()",
  ]);

  removeOrphanedPostgres(docker);
  assert.equal(isRunning(database), false, "its process has gone");
});

test(
  "a new process with the same ID doesn't keep an orphaned test database",
  linuxOnly,
  async () => {
    using database = runPostgres(relabelled(ownerLabels(), "process-start", "1"));

    await assert.eventually(
      () => {
        removeOrphanedPostgres(docker);

        return isRunning(database.id);
      },
      false,
      { timeout: 30_000 },
    );
  },
);

test("databases that can't be matched to a process here are kept", linuxOnly, () => {
  const orphaned = relabelled(ownerLabels(), "process-start", "1");

  using unlabelled = runPostgres([]);
  using elsewhere = runPostgres(relabelled(orphaned, "process-space", "another computer"));
  using unknownProcess = runPostgres(relabelled(orphaned, "process", "unknown"));
  using unknownStart = runPostgres(relabelled(orphaned, "process-start", "undefined"));
  const kept = [unlabelled, elsewhere, unknownProcess, unknownStart];

  for (const { id } of kept) {
    waitUntilReady(id);
  }

  removeOrphanedPostgres(docker);

  assert.deepEqual(
    kept.map(({ id }) => isRunning(id)),
    [true, true, true, true],
  );
});
