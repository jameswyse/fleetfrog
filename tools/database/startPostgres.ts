import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import { localDockerArgs } from "./localDockerArgs.ts";
import { ownerLabels, removeOrphanedPostgres } from "./ownedPostgres.ts";

export function startPostgres(mode: "app" | "tests" = "app") {
  const testSetup =
    mode === "tests"
      ? `
    create schema hub authorization fleetfrog_hub;
    alter role fleetfrog_hub createdb;
    create database fleetfrog_template owner fleetfrog_hub template postgres;
  `
      : "";

  const docker = localDockerArgs();
  const password = randomBytes(32).toString("hex");

  const id = "fleetfrog-test-" + randomBytes(16).toString("hex");
  const kill = () => spawnSync("docker", [...docker, "kill", id], { stdio: "ignore" });
  const close = () => execFileSync("docker", [...docker, "stop", id], { stdio: "ignore" });

  removeOrphanedPostgres(docker);

  try {
    execFileSync(
      "docker",
      [
        ...docker,
        "run",
        "--rm",
        "--detach",
        "--name",
        id,
        ...ownerLabels(),
        "--publish",
        "127.0.0.1::5432",
        "--tmpfs",
        "/var/lib/postgresql",
        "--env",
        "POSTGRES_PASSWORD",
        "postgres:18",
        "-c",
        "max_connections=200",
      ],
      {
        stdio: "ignore",
        env: { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString("hex") },
      },
    );

    execFileSync(
      "docker",
      [
        ...docker,
        "exec",
        "-i",
        "--env",
        "HUB_PASSWORD",
        id,
        "sh",
        "-ec",
        "until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.1; done; exec psql -X -v ON_ERROR_STOP=1 -U postgres",
      ],
      {
        timeout: 30_000,
        env: { ...process.env, HUB_PASSWORD: password },
        input: String.raw`
        \getenv password HUB_PASSWORD
        create extension pg_trgm;
        create role fleetfrog_hub login password :'password';
        alter role fleetfrog_hub set search_path = hub, public;
        grant create on database postgres to fleetfrog_hub;
        ${testSetup}
      `,
      },
    );

    const port = execFileSync(
      "docker",
      [
        ...docker,
        "inspect",
        "-f",
        '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
        id,
      ],
      { encoding: "utf8" },
    ).trim();

    return {
      id,
      url: `postgresql://fleetfrog_hub:${password}@127.0.0.1:${port}/postgres`,
      close,
      kill,
    };
  } catch (error) {
    kill();
    throw error;
  }
}
