import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import path from "node:path";

const label = "dev.fleetfrog.test-database";
const repository = path.resolve(import.meta.dirname, "../..");

function processStart(pid: number) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");

  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
}

function processSpace() {
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

  return [boot, readlinkSync("/proc/self/ns/pid"), process.getuid?.()].join(" ");
}

export function ownerLabels() {
  const labels = [`${label}.worktree=${repository}`, `${label}.process=${process.pid}`];

  if (process.platform === "linux") {
    labels.push(
      `${label}.process-start=${processStart(process.pid)}`,
      `${label}.process-space=${processSpace()}`,
    );
  }

  return labels.flatMap((value) => ["--label", value]);
}

function hasExited(pid: number, start: string) {
  try {
    return processStart(pid) !== start;
  } catch (error) {
    return (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ESRCH")
    );
  }
}

function hasNoConnections(docker: ReadonlyArray<string>, id: string) {
  const { status, stdout } = spawnSync(
    "docker",
    [
      ...docker,
      "exec",
      id,
      "psql",
      "-XAtU",
      "postgres",
      "-c",
      "select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()",
    ],
    { encoding: "utf8", timeout: 5_000 },
  );

  return status === 0 && stdout.trim() === "0";
}

export function removeOrphanedPostgres(docker: ReadonlyArray<string>) {
  if (process.platform !== "linux") {
    return;
  }

  const containers = execFileSync(
    "docker",
    [
      ...docker,
      "ps",
      "--no-trunc",
      "--filter",
      `label=${label}.process-space=${processSpace()}`,
      "--format",
      `{{.ID}} {{.Label "${label}.process"}} {{.Label "${label}.process-start"}}`,
    ],
    { encoding: "utf8" },
  );

  for (const container of containers.split("\n")) {
    const [, id, pid, start] = /^([0-9a-f]{64}) ([1-9][0-9]*) ([0-9]+)$/.exec(container) ?? [];

    if (id && pid && start && hasExited(Number(pid), start) && hasNoConnections(docker, id)) {
      spawnSync("docker", [...docker, "rm", "--force", "--volumes", id], { stdio: "ignore" });
    }
  }
}
