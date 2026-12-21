import { spawn } from "node:child_process";
import { once } from "node:events";

import { startPostgres } from "./startPostgres.ts";

const [command, ...args] = process.argv.slice(2);

if (!command) {
  throw new Error("Supply a command to run with a temporary Postgres database.");
}

let child: ReturnType<typeof spawn> | undefined;
process.once("SIGINT", () => child?.kill("SIGINT"));
process.once("SIGTERM", () => child?.kill("SIGTERM"));

const database = startPostgres();

try {
  child = spawn(command, args, {
    stdio: "inherit",
    env: { ...process.env, FLEETFROG_TEST_DATABASE_URL: database.url },
  });

  await once(child, "exit");
  process.exitCode = child.exitCode ?? 1;
} finally {
  database.close();
}
