import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Effect, Option, Stream } from "effect";

import hubPackage from "../../apps/hub/package.json" with { type: "json" };
import { fleetsFrom } from "../../packages/protocol/src/domain/fleetChange.ts";
import { withDashboard } from "../../tools/e2e/dashboard.ts";
import { step, temporaryInstallations } from "./installation.ts";
import { checkOrchard, machineConnects } from "./orchard.ts";
import { installReleasedAgent, isReleased, releaseBefore } from "./releasedAgent.ts";

import type { Fleet } from "../../packages/protocol/src/domain/fleet.ts";
import type * as orchardTests from "./orchard.ts";

type EarlierTests = Pick<typeof orchardTests, "plantOrchard" | "pairMachine">;

function isEarlierTests(tests: unknown): tests is EarlierTests {
  return (
    typeof tests === "object" &&
    tests !== null &&
    "plantOrchard" in tests &&
    typeof tests.plantOrchard === "function" &&
    "pairMachine" in tests &&
    typeof tests.pairMachine === "function"
  );
}

const [image, earlierImage, earlierCheckout] = process.argv.slice(2);

if (image === undefined || earlierImage === undefined || earlierCheckout === undefined) {
  throw new Error(
    "Name the new hub image, the earlier one and a checkout of the earlier version, such as pnpm test:compose:upgrade fleetfrog-hub:test fleetfrog-hub:earlier ../earlier.",
  );
}

const composeFile = path.resolve(earlierCheckout, "compose.yaml");
const earlierAgent = path.resolve(earlierCheckout, "apps/agent/dist/fleetfrog");
const earlierOrchard = pathToFileURL(path.resolve(earlierCheckout, "tests/compose/orchard.ts"));

const tests: unknown = await import(earlierOrchard.href);
assert(
  isEarlierTests(tests),
  `${earlierOrchard.pathname} doesn't export plantOrchard and pairMachine`,
);

const { directory, install } = await temporaryInstallations();
const earlier = install("upgraded", earlierImage, { composeFile });

const orchard = await step("The earlier version saved a project and a file", async () => {
  await earlier.start();

  return tests.plantOrchard(earlier);
});

const { version } = hubPackage;
const agentVersion = releaseBefore(version);

await using _machine = await step(`A machine paired with the ${agentVersion} agent`, async () => {
  await installReleasedAgent(agentVersion, earlierAgent);

  return tests.pairMachine(earlier, orchard, directory);
});

await step("It connected to the earlier version", () => machineConnects(earlier, orchard));

const upgraded = install("upgraded", image, { composeFile });

await step("The new version kept them, and the owner's sign-in", async () => {
  await upgraded.start();
  await checkOrchard(upgraded, orchard, 1);
});

type Dashboard = Parameters<Parameters<typeof withDashboard>[1]>[0];
type Machine = Fleet["machines"][number];

const repositories = path.join(directory, "repositories");

function changeMachine<A, E>(
  change: (client: Dashboard, machineId: Machine["id"]) => Effect.Effect<A, E>,
  isDone: (machine: Machine, fleet: Fleet) => boolean,
) {
  return withDashboard(
    upgraded.url,
    (client) =>
      Effect.gen(function* () {
        const machines = client.WatchFleet().pipe(
          fleetsFrom,
          Stream.flatMap((fleet) =>
            Stream.fromIterable(fleet.machines).pipe(Stream.map((machine) => ({ machine, fleet }))),
          ),
        );

        const first = yield* Stream.runHead(machines).pipe(Effect.map(Option.getOrThrow));
        yield* change(client, first.machine.id);

        const changed = yield* machines.pipe(
          Stream.filter(({ machine, fleet }) => isDone(machine, fleet)),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        return changed.machine;
      }),
    { cookie: orchard.cookie },
  );
}

async function reportsRepository(name: string) {
  const folder = path.join(repositories, name);
  const remote = `https://example.test/${name}.git`;
  execFileSync("git", ["init", "--quiet", folder]);
  execFileSync("git", ["-C", folder, "remote", "add", "origin", remote]);

  const { info } = await changeMachine(
    (client, machineId) =>
      client
        .SetDiscoveryRoots({ machineId, roots: [repositories] })
        .pipe(Effect.andThen(client.Refresh({ target: { _tag: "Machine", machineId } }))),
    (_, fleet) =>
      fleet.repositories.some(({ checkouts }) =>
        checkouts.some(({ checkout }) => path.basename(checkout.path) === name),
      ),
  );

  return info.agentVersion;
}

await step(`The ${agentVersion} agent reconnected and reported a repository`, async () => {
  await machineConnects(upgraded, orchard);
  assert.equal(await reportsRepository("apples"), agentVersion);
});

const askToUpdate = () =>
  changeMachine(
    (client, machineId) => client.UpdateAgent({ machineId }),
    ({ connection, info, update }) =>
      connection._tag === "Online" && (info.agentVersion === version || update?._tag === "Failed"),
  );

if (await isReleased(version)) {
  await step(`It updated itself to ${version} and reported another repository`, async () => {
    const { info, update } = await askToUpdate();
    assert.deepEqual([info.agentVersion, update], [version, null]);
    assert.equal(await reportsRepository("pears"), version);
  });
} else {
  await step(`It stayed connected when ${version} had no release to install`, async () => {
    const { update } = await askToUpdate();
    assert(update?._tag === "Failed");
    assert.equal(update.message, `There is no FleetFrog ${version} release on GitHub.`);
    assert.equal(await reportsRepository("pears"), agentVersion);
  });
}
