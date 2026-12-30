import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { problemsIn } from "../../projects/projectProblems.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const projectId = randomUUID();
const client = randomUUID();
const session = randomUUID();
const item = randomUUID();

const decision = randomUUID();
const result = randomUUID();
const leak = randomUUID();
const drip = randomUUID();
const valve = randomUUID();
const noise = randomUUID();

const about = { library_item: item, library_version: 1 };
const from = { source_session: session, source_ordinal: 4, source_numbering: 1 };

const first = (record_id: string) => ({ record_id, series: record_id });
const later = (series: string) => ({ record_id: randomUUID(), series, replaces: series });
const deleted = { ...first(randomUUID()), title: null };

const removed = [
  { kind: "decision", ...first(decision), title: "Use the blue lid", recorded_by: client, ...from },
  { kind: "decision", ...later(decision), title: "Use the green lid", ...about },
  { kind: "result", ...first(result), title: "The lid fits", confirmed_at: "2026-09-02", ...about },
  { kind: "result", ...first(randomUUID()), title: "The lid warps", explanation: "In the sun." },
  { kind: "result", ...first(randomUUID()), title: null },
  { kind: "decision", ...first(randomUUID()), title: null },
];

const problems = [
  { kind: "problem", ...first(leak), title: "The pump leaks", workaround: "Tighten the collar" },
  {
    kind: "problem",
    ...later(leak),
    title: "The pump leaks",
    recorded_by: client,
    cost: "One refill",
    reported_origin: JSON.stringify({ app: "Claude Code", machine: "shed" }),
  },
  {
    kind: "problem",
    ...later(leak),
    title: "The pump leaks at the collar",
    description: "Water pools under the housing.",
    recorded_by: client,
    problem_edit: true,
  },
  { kind: "problem", ...first(drip), title: "Water under the pump", merged_into: leak },
  { kind: "update", ...later(leak), title: "Try the wider collar", update_version: 3 },
  { kind: "update", ...later(drip), title: "Seen in the shed", merged_into: leak },
  { kind: "problem", ...first(valve), title: "The valve sticks", writer_searched: true },
  { kind: "fixed", ...later(valve), title: "The valve sticks", explanation: "Replaced." },
  { kind: "problem", ...later(valve), title: "The valve sticks", recorded_by: client },
  { kind: "problem", ...first(noise), title: "The pump hums" },
  { kind: "dismissed", ...later(noise), title: "The pump hums" },
  { kind: "problem", ...deleted },
];

const mixed = problems.flatMap((problem, index) => [problem, ...removed.slice(index, index + 1)]);

const waiting = (id: string, action: string, target: string, input: unknown) => ({
  id,
  owner,
  client,
  action,
  target,
  name: id,
  input_json: JSON.stringify(input),
  asked_revision: "1",
  expires_at: "2100-01-01T00:00:00Z",
  seen_json: "[]",
});

const confirming = [
  "ChangeSettings",
  `ConfirmResult/${result}`,
  { change: { _tag: "ConfirmResult", input: { recordId: result } } },
] as const;

const deleting = (record: string) => ["DeleteRecord", record, { recordId: record }] as const;

const requests = [
  waiting("confirm result", ...confirming),
  waiting("set backups", "ChangeSettings", "SetBackups/backups", {
    change: { _tag: "SetBackups", input: { region: "\0" } },
  }),
  waiting("delete decision", ...deleting(decision)),
  waiting("delete problem", ...deleting(leak)),
  waiting("delete result", ...deleting(result)),
];

const approved = {
  ...waiting("earlier confirmation", ...confirming),
  seen_json: null,
  decision: "Approved",
  decided_at: "2026-09-03T00:00:00Z",
  approved_revision: "1",
};

const kept = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return {
    problems: yield* sql`select to_jsonb(r)-array['confirmed_at','library_item','library_version',
        'source_session','source_ordinal','source_numbering'] as row
      from project_records r where kind not in ('decision','result') order by sequence`,
    items: yield* sql`select to_jsonb(i) as row from library_items i`,
    versions: yield* sql`select to_jsonb(v) as row from library_versions v order by number`,
    files: yield* sql`select to_jsonb(f) as row from library_files f order by save_id`,
    receipts: yield* sql`select ordinal,record_receipts from history_events order by ordinal`,
    read: yield* sql`with ${problemsIn(sql, { owner, projectId })}
      select problem,title,description,workaround,cost,combined,status,came_back from problems order by title`,
  };
});

let before: Effect.Success<typeof kept> | undefined;

const upgrade = upgradedTestDatabase(
  "0172_problemsOnly",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${projectId},'{}')`;
    yield* sql`insert into project_grants(owner,id,access,label) values(${owner},${client},'edit','Shed')`;
    yield* sql`insert into library_items(id,owner,title,last_version) values (${item},${owner},'Lid',2)`;

    for (const number of [1, 2]) {
      const save = randomUUID();
      yield* sql`insert into library_versions(save_id,item_id,number,expected,request,kind,lead,saved_at)
        values (${save},${item},${number},${number - 1},'','document',0,now())`;
      yield* sql`insert into library_files(save_id,position,path,size,sha256,received)
        values (${save},0,'lid.md',3,'abc',true)`;
    }

    yield* sql`insert into history_sessions(owner,session,events,target)
      values (${owner},${session},${mixed.length},${mixed.length})`;

    for (const [ordinal, record] of mixed.entries()) {
      const command = randomUUID();
      yield* sql`insert into project_records ${sql.insert({
        ...record,
        owner,
        project_id: projectId,
        command_id: command,
      })}`;
      yield* sql`insert into history_events(owner,session,ordinal,kind,body,details,record_receipts)
        values (${owner},${session},${ordinal},'result','','{}',
          ${[`${projectId}:${command}:${record.record_id}`]})`;
    }

    for (const request of requests) {
      yield* sql`insert into approval_requests ${sql.insert(request)}`;
    }

    yield* sql`insert into approval_requests ${sql.insert(approved)}`;

    before = yield* kept;
  }),
);

test(
  "upgrading deletes only decisions and results, and leaves problems, saved files and receipts exactly as they were",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert(before);
      assert.deepEqual(yield* kept, before);
      assert.equal(before.problems.length, problems.length);
      assert.equal(before.receipts.length, mixed.length);
      assert.deepEqual(yield* sql`select count(*)::integer as records from project_records`, [
        { records: problems.length },
      ]);
      assert.match(before.read, [
        { problem: noise, status: "dismissed", combined: 1 },
        { problem: leak, status: "open", combined: 3, cost: "One refill" },
        { problem: valve, status: "open", combined: 2, came_back: true },
      ]);

      for (const kind of ["decision", "result"]) {
        const refused = yield* Effect.flip(sql`insert into project_records
          (owner,project_id,command_id,series,kind,title)
          values (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),${kind},'Use the lid')`);

        assert.equal(refused._tag, "SqlError");
      }

      assert.deepEqual(
        yield* sql`select id,decision,expires_at>now() as open from approval_requests order by id`,
        [
          { id: "confirm result", decision: null, open: false },
          { id: "delete decision", decision: null, open: false },
          { id: "delete problem", decision: null, open: true },
          { id: "delete result", decision: null, open: false },
          { id: "earlier confirmation", decision: "Approved", open: true },
          { id: "set backups", decision: null, open: true },
        ],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
