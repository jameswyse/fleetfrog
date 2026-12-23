import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { Effect, Schedule, Stream } from "effect";

import { makeClient, type Client } from "../../packages/protocol/src/dashboard/clientApi.ts";
import { fleetsFrom } from "../../packages/protocol/src/domain/fleetChange.ts";
import { encodePairingString } from "../../packages/protocol/src/pairing/pairingString.ts";
import { withDashboard } from "../../tools/e2e/dashboard.ts";
import {
  agentBinary,
  inheritedEnvironment,
  owner,
  runCommand,
  stop,
} from "../../tools/e2e/environment.ts";

import type { Installation } from "./installation.ts";

const map = "Row 3: apples\n";

async function post(url: string, route: string, body: unknown) {
  const response = await fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify(body),
  });

  assert(response.ok, `${route} answered ${response.status}`);

  return response;
}

export async function setUpOwner({ url }: Installation, code: string) {
  const response = await post(url, "/auth/set-up", { ...owner, code });
  const [cookie] = response.headers.getSetCookie();
  assert(cookie);

  return cookie.split(";", 1).join("");
}

export function createSetUpCode({ compose }: Installation) {
  const command = compose(["exec", "-T", "hub", "fleetfrog-hub", "set-up-code"]);

  return command.toString().split("\n", 1).join("");
}

export const recoverOwner = (hub: Installation) => setUpOwner(hub, createSetUpCode(hub));

function asOwner<A, E>(
  { url }: Installation,
  cookie: string,
  use: (client: Client) => Effect.Effect<A, E>,
) {
  return Effect.runPromise(
    makeClient({ url, headers: { cookie } }).pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.timeout("30 seconds"),
    ),
  );
}

async function saveMap(hub: Installation, cookie: string, title: string, project: string | null) {
  const { address, item } = await asOwner(hub, cookie, (client) =>
    Effect.gen(function* () {
      const progress = yield* client("StartLibrarySave", {
        save: randomUUID(),
        to: { _tag: "New", title, project },
        files: [{ path: "map.txt", size: map.length }],
      });

      assert(progress._tag === "Uploading");

      return progress;
    }),
  );

  const saved = await fetch(`${hub.url}${address}/map.txt`, { method: "PUT", body: map });
  assert.equal(saved.status, 200, "The Library refused a file");

  return item;
}

export async function plantOrchard(hub: Installation) {
  const log = hub.compose(["logs", "--no-color", "hub"]).toString();
  const [code] = /(?:[0-9A-Z]{4}-){3}[0-9A-Z]{4}/u.exec(log) ?? [];
  assert(code, "The hub's log has no set-up code");
  const cookie = await setUpOwner(hub, code);
  const creation = { projectId: randomUUID(), commandId: randomUUID(), name: "Orchard" };
  await asOwner(hub, cookie, (client) => client("Create", creation));
  await saveMap(hub, cookie, "Orchard map", creation.projectId);

  const item = await saveMap(hub, cookie, "Old map", null);
  await asOwner(hub, cookie, (client) => client("TrashFromLibrary", { item, version: null }));

  return { cookie, creation };
}

export type Orchard = Awaited<ReturnType<typeof plantOrchard>>;

export async function checkOrchard(
  hub: Installation,
  { cookie, creation }: Orchard,
  revision: number,
) {
  const { projectId } = creation;
  const nameAt = (saved: number) => (saved === 1 ? creation.name : `${creation.name} ${saved}`);

  const item = await asOwner(hub, cookie, (client) =>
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

      const { items } = yield* client("LibraryItems", { sort: { by: "saved", descending: true } });
      assert.deepEqual(
        items.map(({ title }) => title),
        ["Orchard map"],
      );

      return items[0]?.item;
    }),
  );

  const file = await fetch(`${hub.url}/library-files/${item}/1/map.txt`, { headers: { cookie } });
  assert(file.ok, "The Library didn't serve a file");
  assert.equal(await file.text(), map, "The Library changed a file");
}

export const trashedTitles = (hub: Installation, { cookie }: Orchard) =>
  asOwner(hub, cookie, (client) =>
    client("LibraryTrash", {}).pipe(Effect.map((trash) => trash.map(({ title }) => title))),
  );

export async function pairMachine(
  { url, agentUrl }: Installation,
  { cookie }: Orchard,
  directory: string,
) {
  const home = path.join(directory, "machine");
  mkdirSync(home);

  const environment = inheritedEnvironment(
    { FLEETFROG_INSTANCE: "dev", FLEETFROG_CONFIG_DIR: home },
    home,
  );

  const { code, certificateFingerprint } = await withDashboard(
    url,
    (client) => client.CreatePairingOffer(),
    { cookie },
  );

  const invitation = encodePairingString({ agentUrl, code, certificateFingerprint });
  await runCommand(agentBinary, ["pair", invitation], environment);
  const agent = spawn(agentBinary, ["run"], { env: environment, stdio: "ignore" });

  return { [Symbol.asyncDispose]: () => stop(agent) };
}

export function machineConnects({ url }: Installation, { cookie }: Orchard) {
  return withDashboard(
    url,
    (client) =>
      client.WatchFleet().pipe(
        fleetsFrom,
        Stream.filter(({ machines }) => machines[0]?.connection._tag === "Online"),
        Stream.take(1),
        Stream.runDrain,
      ),
    { cookie },
  );
}
