import { DateTime, Effect, Exit, Layer, Queue, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { RpcClient } from "effect/rpc";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { connection, makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { ClientRpcs, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, live, machine, unconfirmedHub } from "../fleet/testFleet.ts";
import { MachinesPage } from "./MachinesPage.ts";

import type { RequestId } from "effect/rpc/RpcMessage";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { InstalledItem, MachineSkills } from "@fleetfrog/protocol/skills/installedSkills";
import type { SkillSet } from "@fleetfrog/protocol/skills/skillSet";

const at = DateTime.makeUnsafe("2026-09-01T00:00:00Z");
const checksum = "a".repeat(64);

const set: SkillSet = {
  published: {
    number: 4,
    checksum,
    publishedAt: at,
    changed: [],
    restoredFrom: null,
    requestedBy: null,
    items: [],
  },
  draft: [],
  versions: [],
  requests: [],
};

const named = (customName: string, digit: string, changes: Partial<Machine> = {}): Machine => ({
  ...machine,
  id: MachineId.make(`${digit.repeat(8)}-0000-4000-8000-000000000000`),
  customName,
  allowsSkills: true,
  ...changes,
});

const fern = named("Fern", "1");
const oar = named("Oar", "2");
const reed = named("Reed", "3");
const moss = named("Moss", "4");
const pond = named("Pond", "5");
const cove = named("Cove", "6", { connection: { _tag: "Offline", lastSeenAt: at } });
const kelp = named("Kelp", "7", { allowsSkills: false });
const machines = [fern, oar, reed, moss, pond, cove, kelp];

const item = (
  name: string,
  state: InstalledItem["state"] = { _tag: "Installed" },
  notes: Partial<Pick<InstalledItem, "extras" | "unlinked">> = {},
): InstalledItem => ({ name, installed: checksum, state, extras: [], unlinked: [], ...notes });

const edited = item("prune", { _tag: "Edited", files: ["SKILL.md"] });
const clash = item("graft", { _tag: "InTheWay", paths: ["~/.agents/skills/graft"] });
const failed = item("compost", { _tag: "Failed", message: "The disk is full." });

const report = (
  { id }: Machine,
  items: readonly InstalledItem[],
  overrides: readonly string[] = [],
): MachineSkills => ({
  machineId: id,
  checkedAt: at,
  report: { version: 4, checksum, items, overrides },
});

const reports = [
  report(
    fern,
    [
      item("mulch", { _tag: "Installed" }, { extras: ["sample.log"] }),
      item("prune", { _tag: "Installed" }, { unlinked: ["~/.claude/skills/prune"] }),
    ],
    ["~/.codex/AGENTS.override.md"],
  ),
  report(oar, [item("mulch"), edited]),
  report(reed, [item("mulch"), clash]),
  report(moss, [item("mulch"), failed]),
];

type Search = Parameters<typeof AppRoute.SkillsMachines>[0] extends infer Options
  ? NonNullable<Options> extends { readonly search?: infer Found }
    ? Found
    : never
  : never;

const pageOf = (search: Search = {}, admin = true) => ({
  owner: "gardener",
  route: AppRoute.SkillsMachines({ search }),
  set,
  admin,
});

const owned = (listed: readonly Machine[], found = reports) => ({
  machines: listed.map(({ id }) => id),
  reports: found,
});

const start = (search: Search = {}, listed = machines, shown = listed) =>
  HtmlScene.start(MachinesPage, pageOf(search))
    .loaded("fleet", live({ ...fleet, machines: shown }))
    .loaded("reports", owned(listed));

const row = (name: string) => HtmlLocator.role("button", { name });
const link = (name: string) => HtmlLocator.role("link", { name });

const shownNames = (scene: ReturnType<typeof start>) =>
  machines.flatMap(({ customName }) =>
    customName !== null && scene.query(row(customName)) ? [customName] : [],
  );

test("the list shows each machine's version, status and reason", () => {
  const scene = start();

  const rows = scene.all(Locator.tag("li")).map(Locator.textOf);

  const expected = [
    ["Fern", "v4", "Up to date", "All files installed"],
    ["Oar", "v4", "Edited", "prune · SKILL.md"],
    ["Reed", "v4", "Clash", "graft · Path in the way"],
    ["Moss", "v4", "Couldn't install", "compost · The disk is full."],
    ["Pond", "None", "Waiting", "Installing v4"],
    ["Cove", "None", "Offline", "Installs v4 on reconnect"],
    ["Kelp", "None", "Not syncing", "Skills permission off"],
  ];

  assert.equal(rows.length, expected.length);

  for (const [index, texts] of expected.entries()) {
    for (const text of texts) {
      assert(rows[index]?.includes(text), `${text} in ${rows[index]}`);
    }
  }
});

test("Needs attention hides the machines that are up to date", () => {
  assert.deepEqual(shownNames(start({ show: "attention" })), [
    "Oar",
    "Reed",
    "Moss",
    "Pond",
    "Cove",
    "Kelp",
  ]);
});

test("when no machine needs attention, the page offers to show them all", () => {
  const scene = start({ show: "attention" }, [fern]);

  assert(scene.query(Locator.text("No machines need attention")));
  scene.click("Show all machines");
  assert.match(scene.pending[0]?.command.args, { patch: { show: undefined } });
});

test("opening a row puts its machine in the address, and closing it takes it out", () => {
  const closed = start().expect(row("Oar")).toHaveAttribute("aria-expanded", "false");
  closed.click(row("Oar"));
  assert.match(closed.pending[0]?.command.args, { patch: { machine: oar.id } });

  const open = start({ machine: oar.id })
    .expect(row("Oar"))
    .toHaveAttribute("aria-expanded", "true")
    .expect(row("Reed"))
    .toHaveAttribute("aria-expanded", "false");

  open.click(row("Oar"));
  assert.match(open.pending[0]?.command.args, { patch: { machine: undefined } });
});

test("an open row explains the status and links the skill or the permission", () => {
  const cases = [
    [fern, "The installed files match version 4. The draft stays on the hub."],
    [oar, "Oar kept its own copy of prune and installed the rest of the set."],
    [reed, "This path is in the way on Reed. Move or remove it to let FleetFrog install graft."],
    [reed, "The rest of the set is installed."],
    [moss, "Moss couldn't install compost."],
    [pond, "Pond is installing version 4."],
    [cove, "It will install the latest published set when it reconnects."],
    [kelp, "Allow skills on Kelp to install the whole set."],
  ] as const;

  for (const [{ id }, text] of cases) {
    const scene = start({ machine: id });

    assert(
      scene.all(Locator.tag("p")).some((found) => Locator.textOf(found).includes(text)),
      text,
    );
  }

  start({ machine: oar.id })
    .expect(link("prune"))
    .toHaveAttribute("href", AppRoute.Skill.href({ params: { name: "prune" } }));
  start({ machine: kelp.id })
    .expect(link("Agent permissions"))
    .toHaveAttribute("href", AppRoute.AgentSettings.href({ search: { machine: kelp.id } }));
});

test("an open row lists kept files, missing links and overriding instructions", () => {
  const scene = start({ machine: fern.id });

  for (const text of ["sample.log", "~/.claude/skills/prune", "~/.codex/AGENTS.override.md"]) {
    assert(scene.query(Locator.text(text)), text);
  }
});

test("with several problems, each skill keeps its own paths and the rest is claimed once", () => {
  const scene = HtmlScene.start(MachinesPage, pageOf({ machine: oar.id }))
    .loaded("fleet", live({ ...fleet, machines: [oar] }))
    .loaded("reports", owned([oar], [report(oar, [item("mulch"), edited, clash, failed])]));

  const paragraphs = scene.all(Locator.tag("p")).map(Locator.textOf);
  assert.equal(paragraphs.filter((text) => text.includes("rest of the set")).length, 1);

  for (const name of ["prune", "graft", "compost"]) {
    assert(scene.query(link(name)), name);
  }
});

test("before anything is published, the page points to the draft", () => {
  const scene = HtmlScene.start(MachinesPage, { ...pageOf(), set: { ...set, published: null } });

  assert(scene.query(Locator.text("Nothing is published yet")));
  scene.expect(link("View draft")).toHaveAttribute("href", AppRoute.SkillsDraft.href());
});

test("with no machines, the page offers to add one", () => {
  const scene = start({}, []);

  assert(scene.query(Locator.text("No machines yet")));
  scene.expect(link("Add machine")).toHaveAttribute("href", AppRoute.Pair.href());
});

test("someone who isn't an admin gets no links to pages only an admin can open", () => {
  const load = (search: Search, listed: readonly Machine[]) =>
    HtmlScene.start(MachinesPage, pageOf(search, false))
      .loaded("fleet", live({ ...fleet, machines: listed }))
      .loaded("reports", owned(listed));

  const empty = load({}, []);
  assert(empty.query(Locator.text("Ask an admin to add a machine for you.")));
  assert.equal(empty.query(link("Add machine")), undefined);

  const off = load({ machine: kelp.id }, machines);
  assert(off.query(Locator.text("fleetfrog agent allow skills")));
  assert.equal(off.query(link("Agent permissions")), undefined);
});

test("another account's machines on the same hub are left out", () => {
  const scene = start({}, [fern, oar], machines);

  assert.deepEqual(shownNames(scene), ["Fern", "Oar"]);
});

test("a machine that couldn't install anything isn't shown as having the version", () => {
  const scene = HtmlScene.start(MachinesPage, pageOf({ machine: moss.id }))
    .loaded("fleet", live({ ...fleet, machines: [moss] }))
    .loaded("reports", owned([moss], [report(moss, [failed])]));

  const [shown] = scene.all(Locator.tag("li")).map(Locator.textOf);
  assert(shown?.includes("Installed None"), shown);
  assert(shown?.includes("Nothing installed"), shown);
});

test("a failed refresh of an empty list says it may be out of date", () => {
  const scene = start({}, []);
  scene.loadFailed("reports", new StorageUnavailable());

  assert(scene.query(Locator.text("No machines yet")));
  assert(scene.query(Locator.text("Couldn’t refresh these machines. They may be out of date.")));
});

test("a failed refresh keeps the list and says so, but a refusal replaces it", () => {
  const scene = start();
  assert.equal(
    scene.query(Locator.text("Couldn’t refresh these machines. They may be out of date.")),
    undefined,
  );
  scene.loadFailed("reports", new StorageUnavailable());
  assert(scene.query(row("Oar")));
  assert(scene.query(Locator.text("Couldn’t refresh these machines. They may be out of date.")));

  scene.loadFailed("reports", new Denied());
  assert.equal(scene.query(row("Oar")), undefined);
  assert(scene.query(HtmlLocator.role("alert")));
});

const answering = Layer.effect(
  OwnerClient,
  Effect.gen(function* () {
    const requests = yield* Queue.unbounded<RequestId>();

    const { client, write } = yield* RpcClient.makeNoSerialization(ClientRpcs, {
      flatten: true,
      onFromClient: ({ message }) =>
        message._tag === "Request" ? Queue.offer(requests, message.id) : Effect.void,
    });

    yield* Queue.take(requests).pipe(
      Effect.flatMap((requestId) =>
        write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.succeed(owned(machines)) }),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    return yield* makeOwnerClient(() => Effect.succeed(connection(client, Effect.void)));
  }),
);

test(
  "the filter puts Needs attention in the address",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinesPage, pageOf());
      const router = yield* Router.Router;
      yield* TestHost.settle;
      yield* play.click(HtmlLocator.role("button", { name: "Filters" }));
      yield* play.click(HtmlLocator.role("button", { name: /^Needs attention/u }));
      assert.match(router.location().url, /show=attention/u);
    }).pipe(
      Effect.provide([
        unconfirmedHub(Stream.make(live({ ...fleet, machines }))),
        answering,
        Reactivity.layer,
        Router.memory({ ...routing, url: AppRoute.SkillsMachines.href() }),
      ]),
    ),
  ),
);
