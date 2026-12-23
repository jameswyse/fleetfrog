import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { step, temporaryInstallations } from "./installation.ts";
import { checkOrchard } from "./orchard.ts";

import type { plantOrchard } from "./orchard.ts";

function hasPlantOrchard(tests: unknown): tests is { readonly plantOrchard: typeof plantOrchard } {
  return (
    typeof tests === "object" &&
    tests !== null &&
    "plantOrchard" in tests &&
    typeof tests.plantOrchard === "function"
  );
}

const [image, earlierImage, earlierCheckout] = process.argv.slice(2);

if (image === undefined || earlierImage === undefined || earlierCheckout === undefined) {
  throw new Error(
    "Name the new hub image, the earlier one and a checkout of the earlier version, such as pnpm test:compose:upgrade fleetfrog-hub:test fleetfrog-hub:earlier ../earlier.",
  );
}

const composeFile = path.resolve(earlierCheckout, "compose.yaml");
const earlierOrchard = pathToFileURL(path.resolve(earlierCheckout, "tests/compose/orchard.ts"));

const tests: unknown = await import(earlierOrchard.href);
assert(hasPlantOrchard(tests), `${earlierOrchard.pathname} doesn't export plantOrchard`);

const { install } = await temporaryInstallations();
const earlier = install("upgraded", earlierImage, { composeFile });

const orchard = await step("The earlier version saved a project and a file", async () => {
  await earlier.start();

  return tests.plantOrchard(earlier);
});

const upgraded = install("upgraded", image, { composeFile });

await step("The new version kept them, and the owner's sign-in", async () => {
  await upgraded.start();
  await checkOrchard(upgraded, orchard, 1);
});
