import { spawn } from "node:child_process";
import { once } from "node:events";

import { localDockerArgs } from "../database/localDockerArgs.ts";

const docker = localDockerArgs();

process.stdout.write(
  "Wait for Jaeger's ready message before starting the hub with FLEETFROG_TRACE_PORT=14318.\nOpen http://127.0.0.1:16686 to view traces. Press Ctrl+C to stop Jaeger and discard the traces.\n",
);

const viewer = spawn(
  "docker",
  [
    ...docker,
    "run",
    "--rm",
    "--read-only",
    "--tmpfs=/tmp",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--env=OTEL_TRACES_SAMPLER=always_off",
    "--publish",
    "127.0.0.1:14318:4318",
    "--publish",
    "127.0.0.1:16686:16686",
    "cr.jaegertracing.io/jaegertracing/jaeger:2.23.0@sha256:3823829974ccfc2485d2e48b165579091f32295022ae80ca49704e2f4834116e",
  ],
  { detached: true, stdio: "inherit" },
);

process.once("SIGINT", () => viewer.kill("SIGINT"));
const stop = () => viewer.kill("SIGTERM");
process.once("SIGTERM", stop);
process.once("SIGHUP", stop);

await once(viewer, "exit");
process.exitCode = viewer.exitCode ?? 1;
