import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { Effect, Schedule, Stream } from "effect";

import { fleetsFrom } from "../../packages/protocol/src/domain/fleetChange.ts";
import { encodePairingString } from "../../packages/protocol/src/pairing/pairingString.ts";
import { withDashboard } from "../../tools/e2e/dashboard.ts";
import {
  agentBinary,
  hideT3Code,
  inheritedEnvironment,
  runCommand,
  setUpOwner,
  stop,
} from "../../tools/e2e/environment.ts";
import { asOwner } from "./asOwner.ts";
import { checkLibrary, findMaps, plantLibrary } from "./orchardLibrary.ts";

import type { Installation } from "./installation.ts";
import type { PlantedLibrary } from "./orchardLibrary.ts";

export function createSetUpCode({ compose }: Installation) {
  const command = compose(["exec", "-T", "hub", "fleetfrog-hub", "set-up-code"]);

  return command.toString().split("\n", 1).join("");
}

export const recoverOwner = (hub: Installation) => setUpOwner(hub.url, createSetUpCode(hub));

export async function plantOrchard(hub: Installation) {
  const log = hub.compose(["logs", "--no-color", "hub"]).toString();
  const [code] = /(?:[0-9A-Z]{4}-){3}[0-9A-Z]{4}/u.exec(log) ?? [];
  assert(code, "The hub's log has no set-up code");
  const cookie = await setUpOwner(hub.url, code);
  const creation = { projectId: randomUUID(), commandId: randomUUID(), name: "Orchard" };
  await asOwner(hub, cookie, (client) => client("Create", creation));
  const library = await plantLibrary(hub, cookie, creation.projectId);

  return { cookie, creation, library };
}

type PlantedOrchard = Awaited<ReturnType<typeof plantOrchard>>;

export type Orchard = Omit<PlantedOrchard, "library"> & { readonly library?: PlantedLibrary };

export async function checkOrchard(
  hub: Installation,
  { cookie, creation, library }: Orchard,
  revision: number,
) {
  const { projectId } = creation;
  const nameAt = (saved: number) => (saved === 1 ? creation.name : `${creation.name} ${saved}`);

  await asOwner(hub, cookie, (client) =>
    Effect.gen(function* () {
      const { projects } = yield* client("ReadProjects", {}).pipe(
        Effect.retry({
          while: ({ _tag }) => _tag === "ProjectsUnavailable",
          schedule: Schedule.spaced("1 second"),
        }),
      );

      const [project] = projects;
      assert.deepEqual(
        [project?.projectId, project?.revision, project?.name],
        [projectId, revision, nameAt(revision)],
        "The project isn't as it was saved",
      );

      const receipt = yield* client("Create", creation);
      assert.deepEqual([receipt.status, receipt.revision], ["Saved", 1], "The receipt was lost");

      const edit = { projectId, revision, commandId: randomUUID(), name: nameAt(revision + 1) };
      assert.equal((yield* client("Rename", edit)).revision, revision + 1);
    }),
  );

  await checkLibrary(hub, cookie, library ?? (await findMaps(hub, cookie, projectId)));
}

async function waitUntil(reached: () => boolean) {
  const deadline = performance.now() + 30_000;

  while (!reached()) {
    assert(performance.now() < deadline, "The machine took too long");
    await setTimeout(100);
  }
}

export function mlDsaFingerprint({ compose }: Installation) {
  const certificate = compose([
    "exec",
    "-T",
    "hub",
    "cat",
    "/data/agent-tls/ml-dsa-65-certificate.pem",
  ]);

  return new X509Certificate(certificate).fingerprint256;
}

export async function pairMachine(
  { url, agentUrl }: Installation,
  { cookie }: Orchard,
  directory: string,
) {
  const home = path.join(directory, "machine");
  mkdirSync(home);
  writeFileSync(path.join(home, "menu-bar.json"), '{"visible":false}');

  const environment = inheritedEnvironment(
    { FLEETFROG_INSTANCE: "dev", FLEETFROG_CONFIG_DIR: home, PATH: hideT3Code(home) },
    home,
  );

  const {
    endpoint: _endpoint,
    expiresAt: _expiresAt,
    ...invite
  } = await withDashboard(
    url,
    (client) =>
      client.CreatePairingOffer({
        purpose: null,
        features: { repositories: true, sessions: true },
      }),
    { cookie },
  );

  const invitation = encodePairingString({ agentUrl, ...invite });
  const help = execFileSync(agentBinary, ["--help"], { env: environment, encoding: "utf8" });
  const prefix = help.includes("fleetfrog <group>") ? ["agent"] : [];
  await runCommand(agentBinary, [...prefix, "pair", invitation], environment);
  const logFile = path.join(directory, "agent.log");
  const log = openSync(logFile, "a");

  const run = () =>
    spawn(agentBinary, [...prefix, "run"], {
      env: environment,
      stdio: ["ignore", "ignore", log],
    });

  let agent = run();
  const logged = (text: string) => readFileSync(logFile, "utf8").split(text).length - 1;

  return {
    p256Connections: () => logged("checked its P-256 certificate instead"),
    learns: (fingerprint: string) =>
      waitUntil(() =>
        readFileSync(path.join(home, "hub-certificate.json"), "utf8").includes(fingerprint),
      ),
    reconnect: async () => {
      const connections = logged("Connected to hub");
      await stop(agent);
      agent = run();
      await waitUntil(() => logged("Connected to hub") > connections);
    },
    [Symbol.asyncDispose]: async () => {
      await stop(agent);
      closeSync(log);
    },
  };
}

export function machineConnects({ url }: Installation, { cookie }: Orchard) {
  return withDashboard(
    url,
    (client) =>
      client.WatchFleet().pipe(
        fleetsFrom,
        Stream.filter(
          ({ machines }) =>
            machines.length > 0 && machines.every(({ connection }) => connection._tag === "Online"),
        ),
        Stream.take(1),
        Stream.runDrain,
      ),
    { cookie },
  );
}
