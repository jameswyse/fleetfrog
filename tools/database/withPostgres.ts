import { spawn } from "node:child_process";
import { once } from "node:events";

import { ConfigProvider, Effect } from "effect";

import { startPostgres } from "./startPostgres.ts";

const [command, ...args] = process.argv.slice(2);

if (!command) {
  throw new Error("Supply a command to run with a temporary Postgres database.");
}

let child: ReturnType<typeof spawn> | undefined;

function interrupt(signal: NodeJS.Signals) {
  process.exitCode = 1;
  child?.kill(signal);
}

process.on("SIGHUP", interrupt);
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

const mode = command === "ubq" ? "tests" : "app";
const database = startPostgres(mode);

const environment = {
  FLEETFROG_TEST_DATABASE_URL: database.url,
  FLEETFROG_TEST_POSTGRES_CONTAINER: database.id,
};

try {
  if (mode === "tests") {
    const { migrateTemplate } = await import("../../apps/hub/src/persistence/testDatabase.ts");
    await Effect.runPromise(
      migrateTemplate.pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(environment))),
      ),
    );
  }

  if (!process.exitCode) {
    child = spawn(command, args, {
      stdio: "inherit",
      env: { ...process.env, ...environment },
    });

    await once(child, "exit");
    process.exitCode = child.exitCode ?? 1;
  }
} finally {
  database.close();
}
