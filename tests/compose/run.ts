import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { installation, unusedPorts } from "./installation.ts";
import {
  checkOrchard,
  machineConnects,
  pairMachine,
  plantOrchard,
  recoverOwner,
} from "./orchard.ts";
import { reviewRestoredAccess } from "./review.ts";

const [image] = process.argv.slice(2);

if (image === undefined) {
  throw new Error("Name the hub image to test, such as pnpm test:compose fleetfrog-hub:test.");
}

const id = `fleetfrog-test-${process.pid}`;
const directory = mkdtempSync(path.join(tmpdir(), `${id}-`));

const settings = {
  image,
  composeFile: fileURLToPath(new URL("../../compose.yaml", import.meta.url)),
  directory,
  ports: await unusedPorts(),
  databasePassword: `${randomBytes(16).toString("hex")} #$'/@:%`,
};

async function step<A>(description: string, run: () => A | Promise<A>) {
  const started = performance.now();
  const result = await run();
  process.stdout.write(`${description} (${Math.round(performance.now() - started)} ms)\n`);

  return result;
}

const hub = installation({ ...settings, name: id });
const restored = installation({ ...settings, name: `${id}-restored` });

process.once("exit", () => {
  hub.remove();
  restored.remove();
  rmSync(directory, { recursive: true });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => process.exit(1));
}

await step("The hub started on an empty database", hub.start);

const orchard = await step("Its owner set up an account and saved a project and a file", () =>
  plantOrchard(hub),
);

await using _machine = await pairMachine(hub, orchard, directory);
await step("A machine paired and connected", () => machineConnects(hub, orchard));

for (const service of ["hub", "postgres"]) {
  hub.compose(["kill", service]);
  await step(`The installation recovered from a killed ${service}`, async () => {
    hub.start();
    await checkOrchard(hub, orchard);
    await machineConnects(hub, orchard);
  });
}

const backup = await step("The installation was backed up", () => {
  hub.compose(["stop", "hub"]);

  return {
    database: hub.compose([
      "exec",
      "-T",
      "postgres",
      "pg_dump",
      "-U",
      "fleetfrog",
      "-Fc",
      "fleetfrog",
    ]),
    files: hub.compose(["run", "--rm", "-T", "--no-deps", "hub", "tar", "-C", "/data", "-c", "."]),
  };
});

hub.compose(["down"]);

await step("A second installation restored the backup", async () => {
  restored.compose(["up", "--detach", "--wait", "postgres"]);
  restored.compose(
    [
      "exec",
      "-T",
      "postgres",
      "pg_restore",
      "-U",
      "fleetfrog",
      "-d",
      "fleetfrog",
      "--exit-on-error",
    ],
    backup.database,
  );
  restored.compose(
    ["run", "--rm", "-T", "--no-deps", "hub", "tar", "-C", "/data", "-x"],
    backup.files,
  );
  reviewRestoredAccess(restored);
  restored.start();
  const signedInAgain = { ...orchard, cookie: await recoverOwner(restored) };
  await checkOrchard(restored, signedInAgain);
  await machineConnects(restored, signedInAgain);
});
