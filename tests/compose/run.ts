import { randomBytes } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { installation, unusedPorts } from "./installation.ts";
import { checkOrchard, machineConnects, pairMachine, plantOrchard, signIn } from "./orchard.ts";

const [image] = process.argv.slice(2);

if (image === undefined) {
  throw new Error("Name the hub image to test, such as pnpm test:compose fleetfrog-hub:test.");
}

const id = `fleetfrog-test-${process.pid}`;
using directory = mkdtempDisposableSync(path.join(tmpdir(), `${id}-`));

const settings = {
  image,
  composeFile: fileURLToPath(new URL("../../compose.yaml", import.meta.url)),
  directory: directory.path,
  ports: await unusedPorts(),
  databasePassword: `${randomBytes(16).toString("hex")} #$'/@:%`,
};

async function step<A>(description: string, run: () => A | Promise<A>) {
  const started = performance.now();
  const result = await run();
  process.stdout.write(`${description} (${Math.round(performance.now() - started)} ms)\n`);

  return result;
}

using hub = installation({ ...settings, name: id });
await step("The hub started on an empty database", hub.start);

const orchard = await step("Its owner signed in and saved a project and a file", () =>
  plantOrchard(hub),
);

await using _machine = await pairMachine(hub, orchard, directory.path);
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

using restored = installation({ ...settings, name: `${id}-restored` });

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
  restored.start();
  await checkOrchard(restored, { ...orchard, cookie: await signIn(restored) });
  await machineConnects(restored, orchard);
});
