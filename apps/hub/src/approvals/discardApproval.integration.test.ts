import { randomUUID } from "node:crypto";

import { Effect, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { forgetOldRequests } from "./approvalRequests.ts";
import { approvalPage, discardSetup, receiptOf, waiting } from "./testApprovals.ts";

import type { ChangedFile } from "@fleetfrog/protocol/domain/checkout";

test(
  "a person sees what would go and approves it, and the machine gets exactly that",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, requests, nextRun, path, target, machineId } = yield* discardSetup();
      const { requestId, link } = yield* ask({ reason: "Start again from the last commit." });
      assert.equal(link, `${hub.url.replace("0.0.0.0", "localhost")}/approve/${requestId}`);
      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, {
        action: "Discard",
        machine: "barn",
        client: "Workshop",
        reason: "Start again from the last commit.",
        problem: null,
        findings: {
          _tag: "Discard",
          machineId,
          branch: "feature",
          switchTo: null,
          unpushedCommits: 3,
          untrackedKept: 0,
          files: [
            { path: "valves.ts", kind: "Changed", isNew: false },
            { path: "notes/", kind: "UntrackedFolder", isNew: false },
          ],
        },
      });
      assert.equal((yield* page.approve(requestId, shown.revision))._tag, "Running");
      const sent = yield* nextRun();
      assert.deepEqual(sent.request, { _tag: "Discard", path });
      assert.match(sent.guard, {
        repositoryKey: target,
        branch: "feature",
        commit: "a".repeat(40),
        changes: { changed: [{ path: "valves.ts" }], untracked: ["notes/"] },
      });
      assert.match((yield* requests(requestId)).current, [{ state: "Running" }]);
      yield* hub.agent.ReportAction(
        {
          runId: sent.runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Succeeded", result: { _tag: "Discarded", files: 2 } },
            output: [],
          },
        },
        hub.asMachine,
      );
      assert.match(yield* page.show(requestId), {
        _tag: "Finished",
        outcome: { _tag: "Succeeded" },
      });
      assert.match((yield* requests(requestId)).current, [{ state: "Done" }]);

      const entries = (yield* recordedEntries(hub.sql, ["Clients"])).slice(-2);
      assert.match(entries, [
        { event: { _tag: "ActionRequested" }, detail: { viaClient: "Workshop" } },
        { event: { _tag: "ActionApproved" }, detail: { askedBy: "Workshop" } },
      ]);
      assert(!JSON.stringify(entries).includes("Start again"));
    }),
  ),
);

test(
  "two approvals at the same moment discard once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask } = yield* discardSetup();
      const { requestId } = yield* ask();
      const { revision } = waiting(yield* page.show(requestId));

      const answers = yield* Effect.all(
        Array.from({ length: 4 }, () => page.approve(requestId, revision)),
        { concurrency: "unbounded" },
      );

      assert(answers.every(({ _tag }) => _tag === "Running"));
      assert.deepEqual(yield* hub.sql`select count(*)::integer as runs from action_runs`, [
        { runs: 1 },
      ]);
      assert.equal((yield* page.decline(requestId))._tag, "Running");
    }),
  ),
);

test(
  "no client token can open, approve or decline a request, even beside its owner's cookie",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, page, ask } = yield* discardSetup();
      const { requestId } = yield* ask();
      const { revision } = waiting(yield* page.show(requestId));
      const editor = yield* hub.grant(owner, "edit");

      for (const { env } of [grant, editor]) {
        const authorization = `Bearer ${env.FLEETFROG_TOKEN}`;
        const options = { headers: { authorization } };

        const refusals = [
          hub.dashboard.WatchApproval({ id: requestId }, options).pipe(Stream.runHead, Effect.flip),
          hub.dashboard.Approve({ id: requestId, revision }, options).pipe(Effect.flip),
          hub.dashboard.Decline({ id: requestId }, options).pipe(Effect.flip),
        ];

        assert.deepEqual(
          (yield* Effect.all(refusals)).map(({ _tag }) => _tag),
          ["Denied", "Denied", "Denied"],
        );

        for (const cookie of ["", owner]) {
          for (const _tag of ["WatchApproval", "Approve", "Decline"]) {
            const { outcome } = yield* hub.rpc(
              cookie,
              { _tag, id: requestId, revision },
              undefined,
              authorization,
            );

            assert.notEqual(outcome, "Success");
          }
        }

        const upgrade = yield* Effect.promise((signal) =>
          fetch(`${hub.url}/rpc`, { headers: { authorization }, signal }),
        );

        assert.equal(upgrade.status, 401);
      }

      assert.equal((yield* page.show(requestId))._tag, "Waiting");
    }),
  ),
);

test(
  "someone else's request looks like one that never existed, to people and clients",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, ask, requests } = yield* discardSetup();
      const { requestId } = yield* ask();
      const stranger = approvalPage(hub, yield* hub.signIn("stranger"));
      const unknown = randomUUID();
      const nothing = { _tag: "Missing" } as const;

      for (const id of [requestId, unknown, "not-an-id"]) {
        assert.deepEqual(yield* stranger.show(id), nothing);
        assert.deepEqual(yield* stranger.approve(id, ""), nothing);
        assert.deepEqual(yield* stranger.decline(id), nothing);
      }

      const other = yield* hub.grant(owner, "edit");

      const look = (target: string) =>
        Effect.flip(other.client("Actions", { area: "requests", target }));

      assert.deepEqual(yield* look(requestId), yield* look(unknown));
      assert.deepEqual((yield* other.client("Actions", { area: "requests" })).current, []);
      assert.match((yield* requests()).current, [{ requestId, state: "Waiting" }]);
    }),
  ),
);

test(
  "new work needs a fresh look before it can be approved, and is marked as new",
  liveEffect(() =>
    Effect.gen(function* () {
      const { page, ask, report, hub, nextRun } = yield* discardSetup();
      const { requestId } = yield* ask();
      const first = waiting(yield* page.show(requestId));
      yield* report(["valves.ts"], ["notes/", "plan.md"]);
      const refused = waiting(yield* page.approve(requestId, first.revision));
      assert.notEqual(refused.revision, first.revision);
      assert.match(refused.findings, {
        files: [
          { path: "plan.md", isNew: true },
          { path: "valves.ts", isNew: false },
          { path: "notes/", isNew: false },
        ],
      });
      assert.deepEqual(yield* hub.sql`select 1 from action_runs`, []);
      yield* page.approve(requestId, refused.revision);
      assert.match((yield* nextRun()).guard, { changes: { untracked: ["notes/", "plan.md"] } });
    }),
  ),
);

test(
  "asking again gives the same link, and only a real change starts a new day",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, report } = yield* discardSetup();
      const first = yield* ask({ reason: "Clearing it." });
      const { revision } = waiting(yield* page.show(first.requestId));
      assert.deepEqual(yield* ask({ reason: "Clearing it." }), first);
      assert.equal((yield* recordedEntries(hub.sql, ["Clients"])).length, 3);
      const reworded = yield* ask({ reason: "Try another way." });
      assert.equal(reworded.requestId, first.requestId);
      assert.notEqual(reworded.expiresAt, first.expiresAt);
      const answer = waiting(yield* page.approve(first.requestId, revision));
      assert.equal(answer.reason, "Try another way.");
      yield* report(["valves.ts", "pumps.ts"]);
      const changed = yield* ask({ reason: "Try another way." });
      assert.equal(changed.requestId, first.requestId);
      assert.notEqual(changed.expiresAt, reworded.expiresAt);
      assert.match(waiting(yield* page.show(first.requestId)).findings, {
        files: [{ isNew: false }, { isNew: false }],
      });
    }),
  ),
);

test(
  "a declined or expired request changes nothing and can't be approved later",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, requests } = yield* discardSetup();
      const declined = yield* ask({ reason: "Clearing it." });
      const { revision } = waiting(yield* page.show(declined.requestId));
      assert.equal((yield* page.decline(declined.requestId))._tag, "Declined");
      assert.equal((yield* page.approve(declined.requestId, revision))._tag, "Declined");
      const expired = yield* ask();
      assert.notEqual(expired.requestId, declined.requestId);
      yield* hub.sql`update approval_requests set expires_at=now() where id=${expired.requestId}`;
      assert.equal((yield* page.approve(expired.requestId, revision))._tag, "Expired");
      assert.equal((yield* page.decline(expired.requestId))._tag, "Expired");
      assert.match((yield* requests()).current, [{ state: "Expired" }, { state: "Declined" }]);
      assert.deepEqual(yield* hub.sql`select 1 from action_runs`, []);
      assert.deepEqual(
        yield* hub.sql`select reason,seen_json from approval_requests where id=${declined.requestId}`,
        [{ reason: null, seen_json: null }],
      );
      yield* hub.sql`update approval_requests set expires_at=now()-interval '8 days',
        decided_at=case when decided_at is not null then now()-interval '8 days' end`;
      yield* forgetOldRequests.pipe(Effect.provideService(SqlClient.SqlClient, hub.sql));
      assert.deepEqual((yield* requests()).current, []);
      assert.equal((yield* page.show(expired.requestId))._tag, "Missing");
    }),
  ),
);

test(
  "a client that loses access can't have its request approved, and revoking it removes the request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, page, ask, access } = yield* discardSetup();
      const { requestId } = yield* ask();
      yield* access(2, false);
      const current = waiting(yield* page.show(requestId));
      assert(current.problem?.includes("Workshop no longer has access"));
      assert.equal((yield* page.approve(requestId, current.revision))._tag, "Waiting");
      assert.deepEqual(yield* hub.sql`select 1 from action_runs`, []);
      yield* hub.rpc(owner, { _tag: "Revoke", id: grant.id, revision: 3 });
      assert.equal((yield* page.show(requestId))._tag, "Missing");
    }),
  ),
);

test(
  "only an admin can ask for a discard or approve one",
  liveEffect(() =>
    Effect.gen(function* () {
      const member = yield* discardSetup("user");
      const { areas } = yield* member.grant.client("Actions", {});
      assert(!areas.includes("discard") && areas.includes("requests"));
      assert.equal((yield* Effect.flip(member.discard()))._tag, "Denied");
    }),
  ),
);

test(
  "a person who stops being an admin can only decline",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask } = yield* discardSetup();
      const { requestId } = yield* ask();
      const { revision } = waiting(yield* page.show(requestId));
      yield* hub.sql`update users set role='user'`;
      const refused = waiting(yield* page.approve(requestId, revision));
      assert.equal(refused.problem, "Only an admin can discard changes.");
      assert.equal((yield* page.decline(requestId))._tag, "Declined");
    }),
  ),
);

test(
  "a request that can't run now says why and stays waiting",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, connect, report, machineId } = yield* discardSetup();
      const { requestId } = yield* ask();

      const problem = Effect.gen(function* () {
        const current = waiting(yield* page.show(requestId));
        assert.equal((yield* page.approve(requestId, current.revision))._tag, "Waiting");
        assert(current.problem);

        return current.problem;
      });

      yield* connect({ checksDiscard: false }).pipe(Effect.asVoid);
      assert((yield* problem).startsWith("Update the FleetFrog agent on barn"));
      yield* connect({ allowedTiers: ["git"] }).pipe(Effect.asVoid);
      assert((yield* problem).includes("permissions"));
      yield* connect().pipe(Effect.asVoid);
      yield* report(["valves.ts"], [], { operation: "merge" });
      assert.equal(yield* problem, "Finish or abort the merge in this repo first.");
      yield* report([]);
      assert.equal(yield* problem, "There are no changes to discard.");
      yield* hub.checkouts.replace({ machineId, checkouts: [] });
      yield* hub.feed.invalidate;
      assert.equal(yield* problem, "FleetFrog can't find this folder any more.");
      assert.deepEqual(yield* hub.sql`select 1 from action_runs`, []);
    }),
  ),
);

test(
  "discarding to switch lists tracked changes only and says what stays",
  liveEffect(() =>
    Effect.gen(function* () {
      const { page, ask, nextRun, path, report } = yield* discardSetup();
      const { requestId } = yield* ask({ branch: "main" });
      const shown = waiting(yield* page.show(requestId));
      assert.match(shown.findings, {
        switchTo: "main",
        untrackedKept: 1,
        files: [{ path: "valves.ts" }],
      });
      yield* page.approve(requestId, shown.revision);
      const sent = yield* nextRun();
      assert.deepEqual(sent.request, {
        _tag: "Switch",
        path,
        branch: "main",
        stashChanges: false,
        discardChanges: true,
      });
      assert.match(sent.guard, { changes: { untracked: ["notes/"] } });
      const removed = { path: "keys", originalPath: null, staged: "D", unstaged: "." } as const;

      yield* report([], ["keys", "notes/"], { changed: { items: [removed], total: 1 } });
      const again = yield* ask({ branch: "main" });
      assert.match(waiting(yield* page.show(again.requestId)).findings, {
        untrackedKept: 1,
        files: [
          { path: "keys", kind: "Deleted" },
          { path: "keys", kind: "Untracked" },
        ],
      });
    }),
  ),
);

test(
  "the list says what happened to each tracked file, and both names of a renamed one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { page, ask, report } = yield* discardSetup();

      const files: ReadonlyArray<ChangedFile> = [
        { path: "gate.ts", originalPath: "door.ts", staged: "R", unstaged: "M" },
        { path: "old.ts", originalPath: null, staged: ".", unstaged: "D" },
        { path: "new.ts", originalPath: null, staged: "A", unstaged: "." },
        { path: "valves.ts", originalPath: null, staged: "M", unstaged: "." },
      ];

      yield* report([], [], { changed: { items: files, total: files.length } });
      const { requestId } = yield* ask();
      assert.match(waiting(yield* page.show(requestId)).findings, {
        files: [
          { path: "door.ts → gate.ts", kind: "Renamed" },
          { path: "old.ts", kind: "Deleted" },
          { path: "new.ts", kind: "Added" },
          { path: "valves.ts", kind: "Changed" },
        ],
      });
    }),
  ),
);

test(
  "text an agent controls can't hide or reorder what the page says",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, discard, report } = yield* discardSetup();

      for (const reason of [
        "",
        "a\u{202E}b",
        "a\nb",
        "a\u{200B}b",
        "\u{3164}",
        "\u{34F}",
        "x".repeat(281),
      ]) {
        assert.equal((yield* Effect.flip(discard({ reason })))._tag, "InvalidAction");
      }

      yield* hub.sql`update project_grants set label='Work' || chr(8238) || 'shop' || repeat('p', 80)`;
      yield* report([`valves\u{202E}st.exe`]);
      const { requestId } = yield* ask();
      const shown = waiting(yield* page.show(requestId));
      assert.equal(shown.client, "Workshop" + "p".repeat(80));
      assert.match(shown.findings, { files: [{ path: "valves\u{FFFD}st.exe", isNew: false }] });
    }),
  ),
);

test(
  "a client can leave five requests waiting, and deciding one makes room",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, discard, ask } = yield* discardSetup();
      const { requestId } = yield* ask();
      yield* hub.sql`insert into approval_requests
          (id,owner,client,action,target,name,input_json,seen_json,asked_revision,expires_at)
        select id || n,owner,client,action,target || n,name,input_json,seen_json,asked_revision,
          expires_at
        from approval_requests,generate_series(1,4) n`;
      assert.equal((yield* ask()).requestId, requestId);
      yield* page.decline(requestId);
      const again = yield* discard().pipe(Effect.flatMap(receiptOf));
      yield* hub.sql`update approval_requests set target='elsewhere' where id=${again.requestId}`;
      const refused = yield* Effect.flip(discard());
      assert(refused._tag === "InvalidAction" && refused.reason.includes("Too many"));
    }),
  ),
);

test(
  "an open page hears about new work, and access removed before dispatch stops the run",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, page, ask, report } = yield* discardSetup();
      const { requestId } = yield* ask();

      const revisions = yield* page.watch(requestId).pipe(
        Stream.map((approval) => waiting(approval).revision),
        Stream.tap((revision) => report(["valves.ts", `new-${revision.slice(0, 4)}.ts`])),
        Stream.take(2),
        Stream.runCollect,
        Effect.timeout("10 seconds"),
      );

      assert.equal(new Set(revisions).size, 2);
      yield* hub.sql`create function drop_access() returns trigger language plpgsql as $$
        begin update project_grants set fleet_actions=false; return null; end $$`;
      yield* hub.sql`create trigger drop_access after insert on action_runs
        for each row execute function drop_access()`;
      const { revision } = waiting(yield* page.show(requestId));
      yield* page.approve(requestId, revision);
      assert.match(yield* page.show(requestId), {
        _tag: "Finished",
        outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } },
      });
    }),
  ),
);
