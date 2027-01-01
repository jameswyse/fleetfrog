import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Schedule, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { changesIn, installationWithT3, keyOf, paths, recorded } from "./testT3Installation.ts";

import type { T3ProjectsReply, T3ProjectsRequest } from "@fleetfrog/protocol/domain/t3Projects";

test(
  "applies the ticked changes, records them, and then finds nothing left to do",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3();
      const { machineId } = hub;
      const before = changesIn(yield* hub.plan);

      assert.deepEqual(
        before.map(({ _tag }) => _tag),
        ["Update", "Archive", "Archive"],
      );
      assert.deepEqual(hub.asked, [{ _tag: "Read", folders: [...paths, "/home/sam"] }]);

      const [update, first, second] = before;

      assert.deepEqual(yield* hub.update(keyOf(update), keyOf(first)), [
        { machineId, result: { _tag: "Updated", notMade: [], stopped: null } },
      ]);

      const remaining = changesIn(yield* hub.plan);

      assert.deepEqual(
        remaining.map((change) => [change._tag, "title" in change && change.title]),
        [["Archive", second?._tag === "Archive" && second.title]],
      );

      yield* hub.update(keyOf(remaining[0]));
      assert.deepEqual(changesIn(yield* hub.plan), []);

      const updates = yield* recorded(hub, hub.cookie);

      assert.match(updates, [
        { detail: { name: "Orchard", mirrored: { folders: [], archived: [/^orchard-/u] } } },
        {
          event: { machineId, confirmed: true },
          detail: {
            name: "Orchard",
            previousName: "orchard-api",
            mirrored: { added: false, restored: false, archived: [/^orchard-/u] },
          },
        },
      ]);

      const seenByAnother = yield* recorded(hub, yield* hub.signIn("another"));
      assert.deepEqual(
        seenByAnother.map(({ detail }) => detail),
        [null, null],
      );
      assert(!/orchard|home/iu.test(JSON.stringify(seenByAnother)));

      const main = yield* hub.sql`select project_id,repository_key from t3_main_repositories`;
      assert.deepEqual(main, [
        { project_id: hub.projectId, repository_key: "remote:example.test/orchard-api" },
      ]);

      const deleted = yield* hub.rpc(hub.cookie, {
        _tag: "Delete",
        projectId: hub.projectId,
        commandId: randomUUID(),
        revision: 1 + paths.length,
      });

      assert.equal(deleted.outcome, "Success");
      assert.deepEqual(yield* hub.sql`select 1 from t3_main_repositories`, []);
    }),
  ),
);

test(
  "refuses a machine whose plan changed since it was shown, and changes nothing there",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3();
      const { machineId, asked, state, t3 } = hub;
      const [update, first] = changesIn(yield* hub.plan);

      state.answer = (request) => {
        const reply = t3(request);

        return reply._tag === "Projects"
          ? {
              ...reply,
              projects: reply.projects.map((project) => ({ ...project, title: "Renamed" })),
            }
          : reply;
      };

      assert.deepEqual(yield* hub.update(keyOf(update), keyOf(first)), [
        { machineId, result: { _tag: "PlanChanged" } },
      ]);

      state.answer = t3;
      assert.deepEqual(yield* hub.update(keyOf(first)), [
        { machineId, result: { _tag: "PlanChanged" } },
      ]);
      assert.deepEqual([...new Set(asked.map(({ _tag }) => _tag))], ["Read"]);
    }),
  ),
);

test(
  "makes the changes that still fit when another project changed since the plan was shown",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3();
      const { machineId, state, t3 } = hub;
      const [update, first, second] = changesIn(yield* hub.plan);
      assert(second?._tag === "Archive");

      state.answer = (request) => {
        const reply = t3(request);

        return reply._tag === "Projects"
          ? {
              ...reply,
              projects: reply.projects.map((project) =>
                project.title === second.title ? { ...project, title: "Renamed" } : project,
              ),
            }
          : reply;
      };

      assert.deepEqual(yield* hub.update(keyOf(update), keyOf(first), keyOf(second)), [
        {
          machineId,
          result: {
            _tag: "Updated",
            notMade: [{ key: second.key, reason: { _tag: "ProjectChanged" } }],
            stopped: null,
          },
        },
      ]);

      assert.deepEqual(
        changesIn(yield* hub.plan).map((change) => "title" in change && change.title),
        ["Renamed"],
      );
    }),
  ),
);

test(
  "names each change the machine couldn't make and why",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3();
      const { state, t3 } = hub;
      const [update, first, second] = changesIn(yield* hub.plan).map(keyOf);
      assert(update && first && second);

      const answering =
        (change: (request: Extract<T3ProjectsRequest, { _tag: "Change" }>) => T3ProjectsReply) =>
        (request: T3ProjectsRequest) =>
          request._tag === "Change" ? change(request) : t3(request);

      const resultOf = hub
        .update(update, first, second)
        .pipe(Effect.map((results) => results.map(({ result }) => result)));

      state.answer = answering(({ changes: [change] }) => ({
        _tag: "Changed",
        stopped: null,
        results: [
          {
            id: change.id,
            problem: null,
            leftovers: change.archive.map((id, index) => ({
              id,
              outcome: index === 0 ? "Unfinished" : "Archived",
            })),
          },
        ],
      }));
      assert.deepEqual(yield* resultOf, [
        {
          _tag: "Updated",
          notMade: [{ key: first, reason: { _tag: "Unfinished" } }],
          stopped: null,
        },
      ]);

      const reason = { _tag: "Refused", detail: "T3 said no" } as const;
      state.answer = answering(({ changes: [change] }) => ({
        _tag: "Changed",
        stopped: null,
        results: [{ id: change.id, problem: reason, leftovers: [] }],
      }));
      assert.deepEqual(yield* resultOf, [
        {
          _tag: "Updated",
          notMade: [update, first, second].map((key) => ({ key, reason })),
          stopped: null,
        },
      ]);

      state.answer = answering(() => ({ _tag: "Changed", results: [], stopped: "TooSlow" }));
      assert.deepEqual(yield* resultOf, [
        {
          _tag: "Updated",
          notMade: [update, first, second].map((key) => ({
            key,
            reason: { _tag: "NotReached" as const },
          })),
          stopped: "TooSlow",
        },
      ]);

      state.answer = answering(() => ({ _tag: "Unavailable", reason: "NotAllowed" }));
      assert.deepEqual(yield* resultOf, [{ _tag: "Unavailable", problem: "NotAllowed" }]);
    }),
  ),
);

test(
  "records what it may have changed when the machine disconnects or stops partway",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3();
      const { machineId, agents, state, t3 } = hub;
      const [update, first] = changesIn(yield* hub.plan).map(keyOf);
      assert(update && first);

      const detail = {
        name: "Orchard",
        previousName: "orchard-api",
        mirrored: { archived: [/^orchard-/u] },
      };

      const refused = { _tag: "Refused", detail: null } as const;

      state.answer = (request) =>
        request._tag === "Change"
          ? { _tag: "Changed", results: [], stopped: "Failed" }
          : t3(request);
      yield* hub.update(update, first);
      assert.match(yield* recorded(hub, hub.cookie), [{ event: { confirmed: false }, detail }]);

      state.answer = (request) =>
        request._tag === "Change"
          ? {
              _tag: "Changed",
              results: request.changes.map(({ id }) => ({ id, problem: refused, leftovers: [] })),
              stopped: null,
            }
          : t3(request);
      yield* hub.update(update, first);
      assert.match(yield* recorded(hub, hub.cookie), [
        { event: { confirmed: false }, detail: { ...detail, mirrored: { archived: [] } } },
        {},
      ]);

      state.answer = (request) =>
        request._tag === "Change"
          ? {
              _tag: "Changed",
              results: request.changes.map(({ id }) => ({
                id,
                problem: { _tag: "PictureNotSaved" },
                leftovers: [],
              })),
              stopped: null,
            }
          : t3(request);
      yield* hub.update(update, first);
      assert.equal((yield* recorded(hub, hub.cookie)).length, 2);

      state.answer = (request) =>
        request._tag === "Change"
          ? { _tag: "Changed", results: [], stopped: "NotAllowed" }
          : t3(request);
      yield* hub.update(update, first);
      assert.equal((yield* recorded(hub, hub.cookie)).length, 2);

      state.answer = (request) =>
        request._tag === "Change"
          ? {
              _tag: "Changed",
              results: request.changes.map(({ id }) => ({ id, problem: null, leftovers: [] })),
              stopped: "TooSlow",
            }
          : t3(request);
      yield* hub.update(update, first);
      assert.match(yield* recorded(hub, hub.cookie), [
        { event: { confirmed: false }, detail },
        {},
        {},
      ]);

      state.answer = (request) => (request._tag === "Change" ? null : t3(request));

      const waiting = yield* Effect.forkScoped(hub.update(update, first));

      yield* Effect.suspend(() =>
        hub.asked.filter(({ _tag }) => _tag === "Change").length === 6
          ? Effect.void
          : Effect.fail("not sent yet"),
      ).pipe(Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 200 }));
      yield* agents.disconnect(machineId);

      assert.deepEqual(yield* Fiber.join(waiting).pipe(Effect.timeout("5 seconds")), [
        { machineId, result: { _tag: "Unavailable", problem: "NoAnswer" } },
      ]);
      assert.match(yield* recorded(hub, hub.cookie), [
        { event: { confirmed: false }, detail },
        {},
        {},
        {},
      ]);
    }),
  ),
);

test(
  "a machine takes part as soon as its permission is on, even when saving that is slow",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3({ "t3-projects": false });
      const { sql, machineId, feed } = hub;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const holding = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`select 1 from machines where id=${machineId} for update`;
            yield* Deferred.succeed(held, undefined);
            yield* Deferred.await(release);
          }),
        )
        .pipe(Effect.forkScoped);

      yield* Deferred.await(held);

      const allowing = yield* hub.agent
        .Advertise(
          {
            capabilities: {
              allowedTiers: ["git"],
              policyReadable: true,
              updatesItself: false,
              permissions: { "t3-projects": true },
            },
          },
          hub.asMachine,
        )
        .pipe(Effect.forkScoped);

      yield* feed.current("admin", false).pipe(
        Effect.repeat({
          until: ({ machines: [shown] }) =>
            shown?.connection._tag === "Online" &&
            shown.connection.capabilities.permissions?.["t3-projects"] === true,
          schedule: Schedule.spaced("10 millis"),
        }),
      );

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holding);
      yield* Fiber.join(allowing);

      assert.match(yield* hub.plan, { machines: [{ problem: null }] });
    }),
  ),
);

test(
  "says why a machine can't take part without asking its agent",
  liveEffect(() =>
    Effect.gen(function* () {
      const denied = yield* installationWithT3({ "t3-projects": false });

      assert.match(yield* denied.plan, { projects: [], machines: [{ problem: "NotAllowed" }] });
      assert.deepEqual(denied.asked, []);

      const old = yield* installationWithT3({});

      assert.match(yield* old.plan, { projects: [], machines: [{ problem: "OldAgent" }] });
      assert.deepEqual(old.asked, []);
    }),
  ),
);

test(
  "only a signed-in admin can plan or apply changes, and only with their own projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithT3();
      const change = { machineId: hub.machineId, keys: ["key"] as const };
      const member = { headers: { cookie: yield* hub.signIn("member", "user") } };
      const admin = { headers: { cookie: yield* hub.signIn("another") } };

      assert.equal(
        (yield* Effect.flip(hub.dashboard.PlanT3Projects(undefined, member)))._tag,
        "Denied",
      );
      assert.equal(
        (yield* Effect.flip(
          hub.dashboard.UpdateT3Projects({ changes: [change] }, member).pipe(Stream.runDrain),
        ))._tag,
        "Denied",
      );
      assert.equal((yield* Effect.flip(hub.dashboard.PlanT3Projects(undefined)))._tag, "Denied");
      assert.deepEqual((yield* hub.dashboard.PlanT3Projects(undefined, admin)).projects, []);
    }),
  ),
);
