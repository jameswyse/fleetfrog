import { spawn } from "node:child_process";
import { once } from "node:events";

import { runCommand, startEnvironment } from "./environment.ts";

const pnpmPath = process.env.npm_execpath;

if (pnpmPath === undefined) {
  throw new Error("Run this command through pnpm test:e2e.");
}

const controller = new AbortController();
let runner: ReturnType<typeof spawn> | undefined;

function interrupt(signal: NodeJS.Signals) {
  controller.abort(signal);
  runner?.kill(signal);
}

process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

let environment: Awaited<ReturnType<typeof startEnvironment>> | undefined;

try {
  await runCommand(
    pnpmPath,
    ["build", "--filter=@fleetfrog/web", "--filter=@fleetfrog/hub", "--filter=@fleetfrog/agent"],
    process.env,
    controller.signal,
  );
  environment = await startEnvironment(controller.signal);
  controller.signal.throwIfAborted();
  process.stdout.write(`E2E dashboard: ${environment.url}\n`);
  process.stdout.write(`Temporary E2E sandbox: ${environment.directory}\n`);

  if (process.argv.includes("--serve")) {
    process.stdout.write("Press Ctrl+C to stop the fleet and remove the sandbox.\n");
    await once(controller.signal, "abort");
  } else {
    const { migrateTemplate } = await import("../../apps/hub/src/persistence/testDatabase.ts");
    await migrateTemplate(environment.database.url);
    controller.signal.throwIfAborted();
    runner = spawn("e2e", ["run", ...process.argv.slice(2)], {
      env: {
        ...process.env,
        FLEETFROG_E2E_DIR: environment.directory,
        FLEETFROG_E2E_URL: environment.url,
        FLEETFROG_E2E_POSTGRES_CONTAINER: environment.database.id,
        FLEETFROG_E2E_DATABASE_URL: environment.database.url,
        E2E_TELEMETRY_DISABLED: "1",
      },
      detached: true,
      stdio: "inherit",
    });

    await once(runner, "exit");
    process.exitCode = runner.exitCode ?? 1;

    if (runner.exitCode === 130) {
      controller.abort("SIGINT");
    }
  }
} catch (error) {
  if (!controller.signal.aborted) {
    process.exitCode = 1;
    throw error;
  }
} finally {
  await environment?.close(process.exitCode ? "failed" : "finished");
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);

  if (controller.signal.aborted) {
    process.exitCode = controller.signal.reason === "SIGINT" ? 130 : 143;
  }
}
