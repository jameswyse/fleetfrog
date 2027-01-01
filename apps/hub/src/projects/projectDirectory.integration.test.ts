import { randomUUID } from "node:crypto";

import { Effect, Stream } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "../client/testInstallation.ts";
import { pictureIcon } from "../icons/iconPictures.ts";

const directory = Effect.fnUntraced(function* (url: string, cookie: string) {
  const client = yield* makeClient({ url, headers: { cookie } });
  const first = yield* client("WatchProjects", {}).pipe(Stream.runHead);
  assert(first._tag === "Some");
  assert(first.value.directory);

  return first.value.directory;
}, Effect.scoped);

const garden = { id: randomUUID(), name: "Garden", icon: "flower", color: "green" } as const;
const create = { _tag: "SaveGroup", group: garden, projects: [] } as const;

test(
  "a dashboard opened before an upgrade gets each update from a request that ends",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, url, sql } = yield* installation;
      const cookie = yield* signIn("owner");
      const client = yield* makeClient({ url, headers: { cookie } });

      const watch = client("WatchProjects", {}).pipe(
        Stream.runCollect,
        Effect.timeout("5 seconds"),
      );

      assert.match(yield* watch, [{ directory: { groups: [] } }]);
      yield* client("SaveGroup", { group: garden, projects: [] });
      assert.match(yield* watch, [{ directory: { groups: [garden] } }]);
      const modern = yield* makeClient({ url, headers: { cookie, [iconHeader]: iconVersion } });
      const named = { ...garden, icon: "logo:apple" };
      yield* modern("SaveGroup", { group: named, projects: [] });
      const [older] = yield* watch;
      const equivalent = older?.directory?.groups[0];
      assert(equivalent?.icon?.startsWith("data:image/png;base64,") && equivalent);
      const previous = yield* makeClient({ url, headers: { cookie, [iconHeader]: "1" } });
      assert.match(yield* previous("WatchProjects", {}).pipe(Stream.runCollect), [
        { directory: { groups: [equivalent] } },
      ]);
      yield* client("SaveGroup", { group: equivalent, projects: [] });
      assert.match(yield* modern("WatchProjects", {}).pipe(Stream.runCollect), [
        { directory: { groups: [named] } },
      ]);
      const logos = yield* makeClient({ url, headers: { cookie, [iconHeader]: "2" } });
      assert.match(yield* logos("WatchProjects", {}).pipe(Stream.runCollect), [
        { directory: { groups: [named] } },
      ]);

      for (const icon of ["device:mac-mini", "device:apple-tv"]) {
        const device = { ...garden, icon };
        yield* modern("SaveGroup", { group: device, projects: [] });
        const shown = icon === "device:mac-mini" ? device : { ...device, icon: pictureIcon(icon) };
        assert.match(yield* logos("WatchProjects", {}).pipe(Stream.runCollect), [
          { directory: { groups: [shown] } },
        ]);
        yield* logos("SaveGroup", { group: { ...shown, name: "Office" }, projects: [] });
        assert.match(yield* modern("WatchProjects", {}).pipe(Stream.runCollect), [
          { directory: { groups: [{ ...device, name: "Office" }] } },
        ]);
      }

      yield* modern("SaveGroup", { group: named, projects: [] });
      const future = { ...garden, icon: "logo:newer-mark" };
      const invalid = yield* Effect.flip(modern("SaveGroup", { group: future, projects: [] }));
      assert.equal(invalid._tag, "Conflict");
      yield* sql`update directory_groups set icon=${future.icon} where id=${garden.id}`;
      assert.match(yield* modern("WatchProjects", {}).pipe(Stream.runCollect), [
        { directory: { groups: [future] } },
      ]);
      assert.match(yield* watch, [{ directory: { groups: [{ ...garden, icon: null }] } }]);
      yield* previous("SaveGroup", {
        group: { ...garden, icon: null, name: "Orchard" },
        projects: [],
      });
      assert.match(yield* modern("WatchProjects", {}).pipe(Stream.runCollect), [
        { directory: { groups: [{ ...future, name: "Orchard" }] } },
      ]);
      yield* modern("SaveGroup", { group: { ...future, name: "Greenhouse" }, projects: [] });
      assert.match(yield* modern("WatchProjects", {}).pipe(Stream.runCollect), [
        { directory: { groups: [{ ...future, name: "Greenhouse" }] } },
      ]);
    }),
  ),
);

test(
  "directory settings belong to one signed-in owner and stay out of client grants",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, rpc, signIn, url } = yield* installation;
      const owner = yield* signIn("owner");
      const other = yield* signIn("other");
      const { client } = yield* grant(owner, "edit");
      assert.equal((yield* rpc(owner, create, randomUUID())).outcome, "Denied");
      assert.equal(
        (yield* Effect.flip(client("SaveGroup", { group: garden, projects: [] })))._tag,
        "Denied",
      );
      assert.equal(
        (yield* rpc(owner, {
          ...create,
          group: { ...garden, icon: "data:image/svg+xml;base64,AAAA" },
        })).outcome,
        "Defect",
      );
      assert.equal((yield* rpc(owner, create)).outcome, "Success");
      assert.deepEqual(yield* directory(url, other), { revision: 0, groups: [], appearances: [] });

      const {
        groups: [group],
      } = yield* directory(url, owner);

      assert(group);
      const projectId = randomUUID();

      const place = {
        _tag: "SetAppearance",
        revision: 0,
        icon: null,
        projectId,
        groupId: group.id,
      };

      assert.equal((yield* rpc(owner, place)).outcome, "Conflict");
      assert.equal(
        (yield* rpc(other, {
          _tag: "Create",
          name: "Other",
          projectId,
          commandId: randomUUID(),
        })).outcome,
        "Success",
      );
      assert.equal((yield* rpc(other, place)).outcome, "Conflict");
    }),
  ),
);

test(
  "removing a group preserves projects and icons and rejects stale moves",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, url } = yield* installation;
      const cookie = yield* signIn("owner");
      const send = (body: unknown) => rpc(cookie, body);
      const read = directory(url, cookie);
      const projectId = randomUUID();
      assert.equal(
        (yield* send({ _tag: "Create", name: "Orchard", projectId, commandId: randomUUID() }))
          .outcome,
        "Success",
      );
      assert.equal((yield* send(create)).outcome, "Success");

      const place = {
        _tag: "SetAppearance",
        revision: 0,
        icon: "apple",
        projectId,
        groupId: garden.id,
      };

      const races = yield* Effect.all([send(place), send({ ...place, groupId: null })], {
        concurrency: 2,
      });

      assert.deepEqual(races.map((r) => r.outcome).toSorted(), ["Conflict", "Success"]);
      const [first] = (yield* read).appearances;
      assert(first);

      if (first.groupId === null) {
        assert.equal((yield* send({ ...place, revision: first.revision })).outcome, "Success");
      }

      const [placed] = (yield* read).appearances;
      assert.equal((yield* send({ _tag: "DeleteGroup", groupId: garden.id })).outcome, "Success");
      const after = yield* read;
      assert.deepEqual(after.groups, []);
      assert.match(after.appearances, [{ projectId, icon: "apple", groupId: null }]);
      assert.equal(
        (yield* send({ ...place, revision: placed?.revision, groupId: null })).outcome,
        "Conflict",
      );
      assert.equal(
        (yield* send({ _tag: "Delete", projectId, commandId: randomUUID(), revision: 1 })).outcome,
        "Success",
      );
      assert.deepEqual((yield* read).appearances, []);
    }),
  ),
);

test(
  "saving a group sets its details and exactly the projects chosen for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, url } = yield* installation;
      const owner = yield* signIn("owner");
      const other = yield* signIn("other");
      const [orchard, market, foreign] = [randomUUID(), randomUUID(), randomUUID()];

      for (const [cookie, projectId] of [
        [owner, orchard],
        [owner, market],
        [other, foreign],
      ] as const) {
        assert.equal(
          (yield* rpc(cookie, {
            _tag: "Create",
            name: "Project",
            projectId,
            commandId: randomUUID(),
          })).outcome,
          "Success",
        );
      }

      const places = Effect.map(directory(url, owner), ({ appearances }) =>
        Object.fromEntries(
          appearances.map(({ projectId, groupId, icon }) => [projectId, { groupId, icon }]),
        ),
      );

      yield* rpc(owner, {
        _tag: "SetAppearance",
        projectId: orchard,
        icon: "apple",
        groupId: null,
        revision: 0,
      });
      const save = { ...create, projects: [orchard, foreign, randomUUID()] };
      assert.equal((yield* rpc(owner, save)).outcome, "Success");
      assert.deepEqual(yield* places, { [orchard]: { groupId: garden.id, icon: "apple" } });

      const renamed = { ...garden, name: "Allotment", color: null };
      assert.equal(
        (yield* rpc(owner, { ...create, group: renamed, projects: [market] })).outcome,
        "Success",
      );
      assert.deepEqual((yield* directory(url, owner)).groups, [renamed]);
      assert.deepEqual(yield* places, {
        [orchard]: { groupId: null, icon: "apple" },
        [market]: { groupId: garden.id, icon: null },
      });
      assert.deepEqual((yield* directory(url, other)).appearances, []);
    }),
  ),
);

test(
  "groups keep the order they are arranged in, new ones go last and names stay unique",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, url } = yield* installation;
      const owner = yield* signIn("owner");
      const other = yield* signIn("other");
      const group = (name: string) => ({ ...garden, id: randomUUID(), name });
      const [work, home, attic] = [group("Work"), group("Home"), group("Attic")];
      const order = Effect.map(directory(url, owner), ({ groups }) => groups.map((g) => g.name));

      const save = (cookie: string, value: typeof work) =>
        Effect.map(
          rpc(cookie, { _tag: "SaveGroup", group: value, projects: [] }),
          ({ outcome }) => outcome,
        );

      assert.equal(yield* save(other, group("Work")), "Success");
      assert.equal(yield* save(owner, work), "Success");
      assert.equal(yield* save(owner, home), "Success");
      assert.equal(yield* save(owner, group("home")), "Conflict");
      assert.deepEqual(yield* order, ["Work", "Home"]);
      yield* rpc(owner, { _tag: "ArrangeGroups", groupIds: [home.id, work.id] });
      assert.deepEqual(yield* order, ["Home", "Work"]);
      assert.equal(yield* save(owner, attic), "Success");
      assert.equal(yield* save(owner, { ...home, name: "House" }), "Success");
      assert.deepEqual(yield* order, ["House", "Work", "Attic"]);
    }),
  ),
);

test(
  "a group draft saves once and a second editor cannot overwrite it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, url, rpc } = yield* installation;
      const cookie = yield* signIn("owner");
      const client = yield* makeClient({ url, headers: { cookie } });
      const projectId = randomUUID();
      assert.equal(
        (yield* rpc(cookie, {
          _tag: "Create",
          name: "Orchard",
          projectId,
          commandId: randomUUID(),
        })).outcome,
        "Success",
      );
      const other = { ...garden, id: randomUUID(), name: "Work" };
      const first = { revision: 0, groups: [garden, other], members: { [projectId]: garden.id } };
      yield* client("SaveGroups", first);

      const groups = [
        { ...other, name: "Garden" },
        { ...garden, name: "Work" },
      ];

      yield* client("SaveGroups", { revision: 1, groups, members: { [projectId]: other.id } });
      assert.equal(
        (yield* Effect.flip(client("SaveGroups", { ...first, revision: 1, groups: [] })))._tag,
        "Conflict",
      );
      assert.match(yield* directory(url, cookie), {
        revision: 2,
        groups,
        appearances: [{ projectId, groupId: other.id }],
      });
      yield* client("SaveGroups", { revision: 2, groups: [], members: {} });
      assert.match(yield* directory(url, cookie), {
        revision: 3,
        groups: [],
        appearances: [{ projectId, groupId: null }],
      });
    }),
  ),
);
