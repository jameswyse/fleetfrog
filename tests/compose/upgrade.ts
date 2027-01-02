import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Effect, Option, Stream } from "effect";

import hubPackage from "../../apps/hub/package.json" with { type: "json" };
import { fleetsFrom } from "../../packages/protocol/src/domain/fleetChange.ts";
import { withDashboard } from "../../tools/e2e/dashboard.ts";
import { agentBinary } from "../../tools/e2e/environment.ts";
import { git } from "../../tools/e2e/repositories.ts";
import { query, refusalOf, step, temporaryInstallations } from "./installation.ts";
import { checkOrchard, machineConnects } from "./orchard.ts";
import { installReleasedAgent, lastTwoReleases } from "./releasedAgent.ts";
import { useLibraryFromCli } from "./releasedCli.ts";

import type { Fleet } from "../../packages/protocol/src/domain/fleet.ts";
import type { Installation } from "./installation.ts";
import type * as orchardTests from "./orchard.ts";

type EarlierTests = Pick<typeof orchardTests, "plantOrchard" | "pairMachine" | "machineConnects">;
type GoingBackTests = Pick<typeof orchardTests, "checkOrchard" | "recoverOwner">;

function isEarlierTests(tests: unknown): tests is EarlierTests {
  return (
    typeof tests === "object" &&
    tests !== null &&
    "plantOrchard" in tests &&
    typeof tests.plantOrchard === "function" &&
    "pairMachine" in tests &&
    typeof tests.pairMachine === "function" &&
    "machineConnects" in tests &&
    typeof tests.machineConnects === "function"
  );
}

function hasGoingBackTests(tests: EarlierTests): tests is EarlierTests & GoingBackTests {
  return (
    "checkOrchard" in tests &&
    typeof tests.checkOrchard === "function" &&
    "recoverOwner" in tests &&
    typeof tests.recoverOwner === "function"
  );
}

const {
  values: { "go-back": goBack },
  positionals,
} = parseArgs({ allowPositionals: true, options: { "go-back": { type: "boolean" } } });

const earlierCheckout = positionals.at(-1);

if (earlierCheckout === undefined || (positionals.length !== 1 && positionals.length !== 3)) {
  throw new Error(
    "Name a checkout of the earlier version, such as pnpm test:compose:upgrade ../earlier. To test images you built, name the new one and the earlier one first, such as pnpm test:compose:upgrade fleetfrog-hub:test fleetfrog-hub:earlier ../earlier.",
  );
}

const [namedImage, namedEarlierImage] = positionals.length === 3 ? positionals : [];

assert(
  process.platform !== "darwin",
  "Run this on Linux. On a Mac, the install command installs the app, so two releases can't run side by side.",
);

const composeFile = path.resolve(earlierCheckout, "compose.yaml");
const earlierAgent = path.resolve(earlierCheckout, "apps/agent/dist/fleetfrog");
const earlierOrchard = pathToFileURL(path.resolve(earlierCheckout, "tests/compose/orchard.ts"));

const tests: unknown = await import(earlierOrchard.href);
assert(
  isEarlierTests(tests),
  `${earlierOrchard.pathname} doesn't export plantOrchard, pairMachine and machineConnects`,
);

assert(
  !existsSync(earlierAgent),
  `The test installs released agents at ${earlierAgent}. Name a checkout without a built agent.`,
);
process.once("exit", () => rmSync(earlierAgent, { force: true }));

const { directory, install, hubImage } = await temporaryInstallations();

const { image, earlierImage } = await step("The hub images were ready", () => ({
  image: hubImage(namedImage),
  earlierImage: hubImage(namedEarlierImage, path.resolve(earlierCheckout)),
}));

const earlier = install("upgraded", earlierImage, { composeFile });

const planted = await step("The earlier version saved a project and Library files", async () => {
  await earlier.start();

  return tests.plantOrchard(earlier);
});

const { latest, previous } = await lastTwoReleases();
const folderOf = (release: string) => path.join(directory, release);
const cliOf = (release: string) => path.join(folderOf(release), "fleetfrog");
await using machines = new AsyncDisposableStack();

for (const release of [latest, previous]) {
  await step(`A machine with the ${release} agent connected to the earlier version`, async () => {
    mkdirSync(folderOf(release));
    installReleasedAgent(release, path.dirname(earlierAgent), folderOf(release));
    copyFileSync(earlierAgent, cliOf(release));
    machines.use(await tests.pairMachine(earlier, planted, folderOf(release)));
    await tests.machineConnects(earlier, planted);
  });
}

const newestMigration = (hub: Installation) =>
  String(query(hub, "select max(migration_id) from hub.effect_sql_migrations"));

const migrationBefore = newestMigration(earlier);
const upgraded = install("upgraded", image, { composeFile });

await step("The new version kept them, and the owner's sign-in", async () => {
  await upgraded.start();
  await checkOrchard(upgraded, planted, 1);
});

async function goBackThenUpgrade(earlierTests: EarlierTests) {
  assert(
    hasGoingBackTests(earlierTests),
    `${earlierOrchard.pathname} doesn't export checkOrchard and recoverOwner`,
  );

  const changedDatabase = newestMigration(upgraded) !== migrationBefore;
  upgraded.compose(["stop", "hub"]);

  const returned = changedDatabase
    ? await step("The earlier version refused the newer database, then went back", async () => {
        assert.match(refusalOf(earlier, "node dist/main.mjs"), /fleetfrog-hub undo-upgrade/);
        earlier.compose(["run", "--rm", "hub", "fleetfrog-hub", "undo-upgrade"]);
        await earlier.start();

        return {
          orchard: { ...planted, cookie: await earlierTests.recoverOwner(earlier) },
          revision: 1,
        };
      })
    : await step("The earlier version started again on the same database", async () => {
        await earlier.start();

        return { orchard: planted, revision: 2 };
      });

  await step("The earlier version still had the project, files and machines", async () => {
    await earlierTests.checkOrchard(earlier, returned.orchard, returned.revision);
    await earlierTests.machineConnects(earlier, returned.orchard);
  });

  await step("The new version upgraded it again", async () => {
    await upgraded.start();
    await checkOrchard(upgraded, returned.orchard, returned.revision + 1);
    await machineConnects(upgraded, returned.orchard);
  });

  return returned.orchard;
}

const orchard = goBack ? await goBackThenUpgrade(tests) : planted;

if (goBack) {
  await step("This version's CLI saved, found, read and removed Library files", () =>
    useLibraryFromCli(agentBinary, path.join(directory, "cli"), upgraded, orchard),
  );
}

for (const release of [latest, previous]) {
  await step(`The ${release} CLI saved, found, read and removed Library files`, () =>
    useLibraryFromCli(cliOf(release), path.join(folderOf(release), "cli"), upgraded, orchard),
  );
}

type Dashboard = Parameters<Parameters<typeof withDashboard>[1]>[0];
type Machine = Fleet["machines"][number];

const onDashboard = <A, E>(use: (client: Dashboard) => Effect.Effect<A, E>) =>
  withDashboard(upgraded.url, use, { cookie: orchard.cookie });

const firstInFleet = <A>(client: Dashboard, find: (fleet: Fleet) => A | undefined) =>
  client.WatchFleet().pipe(
    fleetsFrom,
    Stream.map(find),
    Stream.filter((found) => found !== undefined),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const machineWith = (release: string) =>
  onDashboard((client) =>
    firstInFleet(client, (fleet) =>
      fleet.machines.find(({ info }) => info.agentVersion === release),
    ),
  );

async function reportsRepository({ id: machineId }: Machine, folder: string, name: string) {
  const repository = path.join(folder, "repositories", name);
  mkdirSync(repository, { recursive: true });
  git(repository, "init", "--quiet");
  git(repository, "remote", "add", "origin", `https://example.test/${name}.git`);

  await onDashboard((client) =>
    Effect.gen(function* () {
      yield* client.SetDiscoveryRoots({
        machineId,
        action: "Add",
        path: path.join(folder, "repositories"),
      });
      yield* client.Refresh({ target: { _tag: "Machine", machineId } });

      yield* firstInFleet(client, ({ repositories }) =>
        repositories
          .flatMap(({ checkouts }) => checkouts)
          .find(
            (reported) =>
              reported.machineId === machineId && path.basename(reported.checkout.path) === name,
          ),
      );
    }),
  );
}

const updateAgent = ({ id: machineId }: Machine) =>
  onDashboard((client) =>
    Effect.gen(function* () {
      yield* client.UpdateAgent({ machineId });

      return yield* firstInFleet(client, (fleet) =>
        fleet.machines.find(
          ({ id, connection, info, update }) =>
            id === machineId &&
            connection._tag === "Online" &&
            (info.agentVersion === latest || update?._tag === "Failed"),
        ),
      );
    }),
  );

await step(`The ${latest} and ${previous} agents reconnected and reported`, async () => {
  await machineConnects(upgraded, orchard);

  for (const release of [latest, previous]) {
    await reportsRepository(await machineWith(release), folderOf(release), "apples");
  }
});

if (hubPackage.version === latest) {
  await step(`The ${previous} agent updated itself to ${latest} and reported`, async () => {
    const machine = await updateAgent(await machineWith(previous));
    assert.equal(machine.info.agentVersion, latest);
    assert.notEqual(machine.update?._tag, "Failed");
    await reportsRepository(machine, folderOf(previous), "pears");
  });
}
