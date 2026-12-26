import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { fleet, machine } from "../fleet/testFleet.ts";
import { placeKey } from "./placeKey.ts";
import { knownPlaces, recentPlaces, type Known } from "./places.ts";
import { rankPlaces } from "./rankPlaces.ts";

const named = (id: string, customName: string) => ({
  ...machine,
  id: MachineId.make(machine.id.replaceAll("a", id)),
  customName,
  pairedAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
});

const known: Known = {
  access: "admin",
  fleet: {
    ...fleet,
    machines: [
      named("1", "Greenhouse"),
      named("2", "Orchard greenhouse"),
      named("3", "Green"),
      named("4", "Pump house"),
    ],
  },
  repositories: [],
  projects: null,
  names: { sessions: [], items: [], problems: [] },
  dark: false,
  blurred: false,
};

function machinesFor(text: string, visits: ReadonlyArray<string> = []) {
  const machines = knownPlaces(known).filter(({ within }) => within === "Machine");

  return rankPlaces(machines, text, visits).map(({ name }) => name);
}

test("a whole name comes before names that start with it, then names that contain it", () => {
  assert.deepEqual(machinesFor("green"), ["Green", "Greenhouse", "Orchard greenhouse"]);
});

test("a small typing mistake still finds the name", () => {
  for (const typed of ["greenhuose", "greenhose", "gerenhouse", "greenhousse"]) {
    assert.deepEqual(machinesFor(typed), ["Greenhouse", "Orchard greenhouse"], typed);
  }
});

test("a different short word is not taken for a typing mistake", () => {
  assert.deepEqual(machinesFor("dump"), []);
  assert.deepEqual(machinesFor("pum"), ["Pump house"]);
});

test("the start of the word Machine doesn't list every machine", () => {
  assert.deepEqual(machinesFor("mac"), []);
  assert.equal(machinesFor("machine").length, 4);
});

test("a main page is found by its name with the word page", () => {
  assert.equal(rankPlaces(knownPlaces(known), "usage page", []).at(0)?.name, "Usage");
});

test("plan limits are found on their own page, by people who can sign in", () => {
  const find = (access: Known["access"]) =>
    rankPlaces(knownPlaces({ ...known, access }), "limits", []).map(({ name }) => name);

  assert.deepEqual(find("user"), ["Limits"]);
  assert.deepEqual(find("Open"), []);
});

test("every word has to match, in any order", () => {
  assert.deepEqual(machinesFor("green orch"), ["Orchard greenhouse"]);
  assert.deepEqual(machinesFor("green lathe"), []);
});

test("names that match equally well are listed with the most recently opened first", () => {
  const texts = known.fleet?.machines ?? [];
  const twins = { ...known, fleet: { ...fleet, machines: texts.slice(0, 2) } };
  const places = knownPlaces(twins).map((place) => ({ ...place, name: "Shed" }));
  const second = places.at(1);
  assert(second);

  assert.equal(rankPlaces(places, "shed", [second.key]).at(0)?.key, second.key);
});

test("someone who isn't an administrator is offered only the pages they can open", () => {
  const find = (access: Known["access"], text: string) =>
    rankPlaces(knownPlaces({ ...known, access }), text, []).map(({ name }) => name);

  assert(find("admin", "fleet").includes("Fleet"));
  assert(find("admin", "backups").includes("Backups"));
  assert.deepEqual(find("user", "greenhouse"), []);
  assert(!find("user", "fleet").includes("Fleet"));
  assert(!find("user", "backups").includes("Backups"));
  assert(!find("Open", "sessions").includes("Sessions"));
});

test("recent places keep the order they were opened in and leave out what is gone", () => {
  const removed = placeKey(AppRoute.Machine({ params: { machineId: named("9", "Removed").id } }));

  const greenhouse = placeKey(
    AppRoute.Machine({ params: { machineId: named("1", "Greenhouse").id } }),
  );

  const visits = [AppRoute.Running.href(), removed, greenhouse];
  const loaded = { fleet: false, repositories: false, projects: false, names: false };

  assert.deepEqual(
    recentPlaces(knownPlaces(known), visits, loaded)
      .slice(0, 3)
      .map(({ name }) => name),
    ["Running", "Greenhouse", "Fleet"],
  );

  assert.deepEqual(
    recentPlaces(knownPlaces({ ...known, fleet: null }), visits, { ...loaded, fleet: true })
      .slice(0, 3)
      .map(({ key }) => key),
    visits,
  );
});

test("both Repos lists share one command menu visit", () => {
  const repos = placeKey(AppRoute.Repositories());
  assert.equal(placeKey(AppRoute.LocalWork({ search: { q: "work" } })), repos);
  assert.equal(placeKey(AppRoute.RepositoryGrid()), repos);
});
