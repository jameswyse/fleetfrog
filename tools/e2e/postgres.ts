import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export function startPostgres() {
  const [context, host] = execFileSync(
    "docker",
    ["context", "inspect", "--format", "{{.Name}} {{.Endpoints.docker.Host}}"],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .split(" ");

  if (
    !context ||
    !host ||
    !/^(unix:|npipe:|tcp:\/\/(localhost|127\.0\.0\.1|\[::1\]):[0-9]+$)/.test(host)
  ) {
    throw new Error("Choose a local Docker context to run FleetFrog tests or demos.");
  }

  const docker = context === "default" ? ["--host", host] : ["--context", context];
  const password = randomBytes(32).toString("hex");

  const id = "fleetfrog-test-" + randomBytes(16).toString("hex");
  const close = () => execFileSync("docker", [...docker, "stop", id], { stdio: "ignore" });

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
        "--publish",
        "127.0.0.1::5432",
        "--tmpfs",
        "/var/lib/postgresql/data",
        "--env",
        "POSTGRES_PASSWORD",
        "postgres:17",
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
        create schema hub authorization fleetfrog_hub;
        alter role fleetfrog_hub set search_path = hub, public;
        grant create on database postgres to fleetfrog_hub;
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

    return { url: `postgresql://fleetfrog_hub:${password}@127.0.0.1:${port}/postgres`, close };
  } catch (error) {
    spawnSync("docker", [...docker, "stop", id], { stdio: "ignore" });
    throw error;
  }
}
