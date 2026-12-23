import { step, temporaryInstallations } from "./installation.ts";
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

const { directory, install } = await temporaryInstallations();
const hub = install("fresh", image);

await step("The hub started on an empty database", hub.start);

const orchard = await step("Its owner set up an account and saved a project and a file", () =>
  plantOrchard(hub),
);

await using _machine = await pairMachine(hub, orchard, directory);
await step("A machine paired and connected", () => machineConnects(hub, orchard));

for (const [service, revision] of [
  ["hub", 1],
  ["postgres", 2],
] as const) {
  hub.compose(["kill", service]);
  await step(`The installation recovered from a killed ${service}`, async () => {
    await hub.start();
    await checkOrchard(hub, orchard, revision);
    await machineConnects(hub, orchard);
  });
}

const backup = await step("The installation was backed up", () => {
  hub.compose(["exec", "-T", "hub", "fleetfrog-hub", "set-up-code"]);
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

const restored = install("restored", image);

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
  await restored.start();
  const signedInAgain = { ...orchard, cookie: await recoverOwner(restored) };
  await checkOrchard(restored, signedInAgain, 3);
  await machineConnects(restored, signedInAgain);
});
