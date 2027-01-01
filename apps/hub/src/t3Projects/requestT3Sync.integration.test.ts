import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { approvalPage, receiptOf, waiting } from "../approvals/testApprovals.ts";
import { changesIn, installationWithT3, keyOf, recorded } from "./testT3Installation.ts";

const setUp = Effect.fnUntraced(function* () {
  const hub = yield* installationWithT3();
  const grant = yield* hub.grant(hub.cookie, "read");

  const allow = (revision: number, fleetActions: boolean) =>
    hub.rpc(hub.cookie, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Notebook",
      historyRead: false,
      projects: "all",
      fleetActions,
    });

  const list = (area = "sync-to-t3-code") => grant.client("Actions", { area });

  const ask = Effect.fnUntraced(function* (input: { readonly keys?: readonly string[] } = {}) {
    const { revision } = yield* list();
    assert(revision);

    return yield* grant.client("Act", { action: "SyncToT3Code", revision, input });
  });

  yield* allow(1, true);

  return { hub, allow, list, ask, page: approvalPage(hub, hub.cookie), client: grant.client };
});

test(
  "an agent's sync changes nothing until its person approves the changes it lists",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, client, list, page } = yield* setUp();
      const { revision } = yield* list();
      assert(revision);

      let unfinished = 1;

      hub.state.answer = (request) => {
        const reply = hub.t3(request);

        return reply._tag === "Projects"
          ? {
              ...reply,
              projects: reply.projects.map((project, index) => ({
                ...project,
                unfinished: index > 0 && index <= unfinished,
              })),
            }
          : reply;
      };

      const planned = changesIn(yield* hub.plan);

      const { requestId } = yield* receiptOf(
        yield* client("Act", {
          action: "SyncToT3Code",
          revision,
          input: { keys: planned.map(keyOf) },
        }),
      );

      const shown = waiting(yield* page.show(requestId));

      assert.match(shown, {
        action: "SyncToT3Code",
        name: "“Orchard”",
        problem: null,
        findings: {
          _tag: "SyncToT3Code",
          projects: [{ name: "Orchard" }],
          changes: [{ machineId: hub.machineId, keys: planned.map(keyOf) }],
        },
      });
      assert(hub.asked.every(({ _tag }) => _tag === "Read"));

      unfinished = 3;
      const done = yield* page.approve(requestId, shown.revision);
      assert.match(done, { _tag: "Finished", outcome: null, done: 1 });
      assert.deepEqual(changesIn(yield* hub.plan), []);
      assert.match(yield* recorded(hub, hub.cookie), [{ event: { confirmed: true } }]);
      assert.match((yield* list("requests")).current, [{ state: "Done" }]);

      const changes = hub.asked.filter(({ _tag }) => _tag === "Change").length;
      assert.deepEqual(yield* page.approve(requestId, shown.revision), done);
      assert.equal(hub.asked.filter(({ _tag }) => _tag === "Change").length, changes);
    }),
  ),
);

test(
  "an approved sync leaves a machine alone when its projects changed after the request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, list, page } = yield* setUp();
      const { requestId } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(requestId));

      hub.state.answer = (request) => {
        const reply = hub.t3(request);

        return reply._tag === "Projects"
          ? {
              ...reply,
              projects: reply.projects.map((project) => ({ ...project, title: "Renamed" })),
            }
          : reply;
      };

      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Finished",
        outcome: {
          _tag: "Failed",
          message: /nothing was synced, because its changes are different now/u,
        },
        done: 0,
      });
      assert(hub.asked.every(({ _tag }) => _tag === "Read"));
      assert.match((yield* list("requests")).current, [
        { state: "Failed", problem: /nothing was synced/u },
      ]);
    }),
  ),
);

test(
  "a sync that stops partway says how many changes it couldn't confirm",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, list, page } = yield* setUp();
      const { requestId } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(requestId));

      hub.state.answer = (request) => {
        const reply = hub.t3(request);

        return reply._tag === "Changed" ? { ...reply, results: [], stopped: "TooSlow" } : reply;
      };

      const message = /: FleetFrog couldn't confirm 3 changes\.$/u;

      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Finished",
        outcome: { _tag: "Failed", message },
      });
      assert.match((yield* list("requests")).current, [{ state: "Failed", problem: message }]);
    }),
  ),
);

test(
  "a folder the agent can't open is named to the person and the agent that asked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, list, page } = yield* setUp();
      const { requestId } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(requestId));

      hub.state.answer = (request) => {
        const reply = hub.t3(request);

        return reply._tag === "Changed"
          ? {
              ...reply,
              results: reply.results.map((result) => ({
                ...result,
                problem: { _tag: "FolderUnavailable" as const, path: "/mnt/\u{202E}orchard-web" },
                leftovers: [],
              })),
            }
          : reply;
      };

      const message =
        /: 3 changes weren't made, because the agent couldn't open \/mnt\/\u{FFFD}orchard-web\.$/u;

      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Finished",
        outcome: { _tag: "Failed", message },
      });
      assert.match((yield* list("requests")).current, [{ state: "Failed", problem: message }]);
    }),
  ),
);

test(
  "the approval shows hidden characters in T3 Code's names",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page } = yield* setUp();

      hub.state.answer = (request) => {
        const reply = hub.t3(request);

        return reply._tag === "Projects"
          ? {
              ...reply,
              projects: reply.projects.map((project) => ({
                ...project,
                title: `\u{202E}${project.title}`,
              })),
            }
          : reply;
      };

      const { requestId } = yield* receiptOf(yield* ask());
      const { findings } = waiting(yield* page.show(requestId));
      const text = JSON.stringify(findings);
      assert(text.includes("\u{FFFD}orchard-api"));
      assert(!text.includes("\u{202E}"));
    }),
  ),
);

test(
  "an agent can ask for some of the changes, but not for an archive without its project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page } = yield* setUp();
      const [update, first, second] = changesIn(yield* hub.plan).map(keyOf);
      assert(update && first && second);

      for (const keys of [[first], [update, "unknown"]]) {
        assert.equal((yield* Effect.flip(ask({ keys })))._tag, "InvalidAction");
      }

      const { requestId } = yield* receiptOf(yield* ask({ keys: [update, first] }));
      const shown = waiting(yield* page.show(requestId));
      yield* page.approve(requestId, shown.revision);
      assert.deepEqual(changesIn(yield* hub.plan).length, 1);
    }),
  ),
);

test(
  "only an admin's client with repo and machine actions can ask, and losing them stops the sync",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, allow, ask, list, page } = yield* setUp();
      const { requestId } = yield* receiptOf(yield* ask());
      const shown = waiting(yield* page.show(requestId));
      yield* allow(2, false);
      assert.equal((yield* Effect.flip(list()))._tag, "Denied");
      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Waiting",
        findings: null,
      });
      assert(hub.asked.every(({ _tag }) => _tag === "Read"));

      yield* allow(3, true);
      assert.match((yield* list("requests")).current, [{ requestId }]);
      yield* hub.sql`update users set role='user' where id=(select owner from approval_requests where id=${requestId})`;
      assert.deepEqual((yield* list("requests")).current, []);

      const member = yield* hub.signIn("robin", "user");
      const grant = yield* hub.grant(member, "read");
      yield* hub.rpc(member, {
        _tag: "Update",
        id: grant.id,
        revision: 1,
        label: "Notebook",
        historyRead: false,
        projects: "all",
        fleetActions: true,
      });
      const { areas } = yield* grant.client("Actions", {});
      assert(!areas.includes("sync-to-t3-code"));
      assert.equal(
        (yield* Effect.flip(grant.client("Actions", { area: "sync-to-t3-code" })))._tag,
        "Denied",
      );
    }),
  ),
);
