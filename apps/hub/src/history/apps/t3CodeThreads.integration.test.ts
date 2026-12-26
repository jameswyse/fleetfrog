import { randomUUID } from "node:crypto";

import { Array, Clock, Duration, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { T3CodeTurn, T3ThreadAnswer } from "@fleetfrog/protocol/domain/t3Code";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { sessionLibrary } from "../testSessions.ts";
import { answerT3Code } from "./t3CodeThreads.ts";
import { sentFromThread } from "./testT3Prompts.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { ThreadSession } from "@fleetfrog/protocol/domain/t3Code";

import type { RecordedSession } from "../testSessions.ts";

const version = "0.1.18";
const linkTo = (thread: string) => `https://app.t3.codes/threads/shed/${thread}`;

const ask = (thread: string, session: string, ...others: readonly ThreadSession[]) =>
  T3CodeTurn.cases.Read.make({ thread, sessions: [...others, { tool: "codex", session }] });

const nothingDue = T3CodeTurn.cases.Wait.make({ seconds: 60 });

const found = (thread: string, title: string, link: string | null = linkTo(thread)) =>
  T3ThreadAnswer.cases.Read.make({ thread, title, link });

const missing = (thread: string) => T3ThreadAnswer.cases.Missing.make({ thread });
const failed = (thread: string) => T3ThreadAnswer.cases.Failed.make({ thread });

interface ToolEvent {
  readonly [field: string]: string;
  readonly kind: string;
  readonly call: string;
  readonly body: string;
}

const toolCall = (
  name: string,
  body: string,
  result: string,
  call: string,
): Array.NonEmptyReadonlyArray<ToolEvent> => [
  { kind: "call", call, name: `mcp__t3-code__${name}`, body },
  { kind: "result", call, body: result },
];

const inThread = (thread: string, call: string = randomUUID()) =>
  toolCall("t3_thread_list", "{}", JSON.stringify({ threads: [], currentThreadId: thread }), call);

const renamed = (thread: string, title: string) =>
  toolCall(
    "t3_thread_update",
    JSON.stringify({ title }),
    JSON.stringify({ threadId: thread, action: "rename" }),
    randomUUID(),
  );

const prompt = (body: string) => ({ kind: "user", body });

const threadLibrary = Effect.gen(function* () {
  const library = yield* sessionLibrary;
  const { machineId, machines, database, reader, describer } = library;
  const clock = yield* TestClock.make();
  const start = yield* Clock.currentTimeMillis;
  const time = (minutes: number) => new Date(start + minutes * 60_000).toISOString();

  yield* clock.setTime(start);
  yield* machines.recordT3CodeVersion({ machineId, version });

  const report = (
    answer?: T3ThreadAnswer,
    from: { readonly machine?: MachineId; readonly version?: string | null } = {},
  ) =>
    answerT3Code({ machine: machineId, version, answer, ...from }).pipe(
      Effect.provideService(Clock.Clock, clock),
      Effect.provide(Layer.merge(database, ChangeNotices.layer)),
    );

  const record = (session: RecordedSession) =>
    library
      .record([{ machine: machineId, at: time(0), ...session }])
      .pipe(Effect.map(([id]) => id));

  const shown = (session: typeof SessionId.Type) =>
    reader
      .client("Outline", { session })
      .pipe(Effect.map(({ session: { title, threadLink } }) => ({ title, link: threadLink })));

  const change = <A, E>(effect: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
    SqlClient.SqlClient.use(effect).pipe(Effect.provide(database));

  const add = (session: typeof SessionId.Type, events: ReturnType<typeof toolCall>) =>
    change((sql) =>
      Effect.gen(function* () {
        const [held] =
          yield* sql`select owner,events from history_sessions where session=${session}`;

        assert(held);

        yield* sql`insert into history_events ${sql.insert(
          Array.map(events, ({ body, ...details }, index) => ({
            owner: held.owner,
            session,
            ordinal: Number(held.events) + index,
            kind: details.kind,
            body,
            prompt: false,
            details: JSON.stringify({ at: null, turn: null, model: null, ...details }),
          })),
        )}`;

        yield* sql`update history_sessions set events=events+${events.length},target=target+${events.length}
          where session=${session}`;
      }),
    ).pipe(Effect.andThen(describer.describeUnread));

  return {
    ...library,
    time,
    report,
    record,
    shown,
    change,
    add,
    pass: (minutes: number) => clock.adjust(Duration.minutes(minutes)),
  };
});

test(
  "a session in a T3 Code thread shows the thread's title and link, and no other session does",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown } = yield* threadLibrary;
      const matched = yield* record({ events: [prompt("Plan it"), ...inThread("orchard")] });
      const unmatched = yield* record({ events: [prompt("Plan it")] });

      assert.deepEqual(yield* shown(matched), { title: "Plan it", link: null });
      assert.deepEqual(yield* report(), ask("orchard", matched));
      assert.deepEqual(yield* report(found("orchard", "Prune the orchard")), nothingDue);
      assert.deepEqual(yield* shown(matched), {
        title: "Prune the orchard",
        link: linkTo("orchard"),
      });
      assert.deepEqual(yield* shown(unmatched), { title: "Plan it", link: null });
    }),
  ),
);

test(
  "a thread is asked about at once when new or renamed by its agent, and ever more rarely as it stays quiet",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, add, change, pass, time } = yield* threadLibrary;
      const session = yield* record({ events: [prompt("Plan it"), ...inThread("orchard")] });

      assert.deepEqual(yield* report(found("orchard", "First")), nothingDue);

      yield* pass(14);
      assert.deepEqual(yield* report(), nothingDue);
      yield* pass(2);
      assert.deepEqual(yield* report(), ask("orchard", session));
      assert.deepEqual(yield* report(found("orchard", "Second")), nothingDue);
      assert.equal((yield* shown(session)).title, "Second");

      yield* add(session, renamed("orchard", "Third"));
      assert.deepEqual(yield* report(), ask("orchard", session));
      assert.deepEqual(yield* report(found("orchard", "Third")), nothingDue);

      yield* pass(24 * 60);
      assert.deepEqual(yield* report(found("orchard", "Third")), nothingDue);
      yield* pass(23 * 60);
      assert.deepEqual(yield* report(), nothingDue);

      const newer = yield* record({
        tool: "claude-code",
        at: time(47 * 60),
        events: [prompt("Carry on"), ...inThread("orchard")],
      });

      const [held] = yield* change(
        (sql) => sql`select source_session from history_sessions where session=${newer}`,
      );

      assert.deepEqual(
        yield* report(),
        ask("orchard", session, { tool: "claude-code", session: String(held?.source_session) }),
      );
      assert.deepEqual(yield* report(found("orchard", "Fourth")), nothingDue);
      assert.equal((yield* shown(session)).title, "Fourth");
      assert.equal((yield* shown(newer)).title, "Fourth");
    }),
  ),
);

test(
  "a thread that has been quiet for months is still asked about every month",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, pass, time } = yield* threadLibrary;

      const session = yield* record({ at: time(-180 * 24 * 60), events: inThread("orchard") });

      yield* report(found("orchard", "Prune the orchard"));
      yield* pass(29 * 24 * 60);
      assert.deepEqual(yield* report(), nothingDue);
      yield* pass(24 * 60);
      assert.deepEqual(yield* report(), ask("orchard", session));
    }),
  ),
);

test(
  "a deleted thread loses its link and a T3 Code that can't answer changes nothing, then is retried",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, pass } = yield* threadLibrary;
      const session = yield* record({ events: [prompt("Plan it"), ...inThread("orchard")] });
      const kept = { title: "Prune the orchard", link: linkTo("orchard") };

      yield* report(found("orchard", kept.title));
      yield* pass(20);
      assert.deepEqual(yield* report(failed("orchard")), nothingDue);
      assert.deepEqual(yield* shown(session), kept);

      yield* pass(59);
      assert.deepEqual(yield* report(), nothingDue);
      yield* pass(2);
      assert.deepEqual(yield* report(), ask("orchard", session));
      assert.deepEqual(yield* report(failed("orchard")), nothingDue);
      yield* pass(61);
      assert.deepEqual(yield* report(), nothingDue);
      yield* pass(60);
      assert.deepEqual(yield* report(), ask("orchard", session));

      yield* report(missing("orchard"));
      assert.deepEqual(yield* shown(session), { ...kept, link: null });
    }),
  ),
);

test(
  "a T3 Code that has gone hides the link and is asked nothing, and its titles stay",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, machines, machineId } = yield* threadLibrary;
      const session = yield* record({ events: [prompt("Plan it"), ...inThread("orchard")] });

      yield* report(found("orchard", "Prune the orchard"));
      yield* record({ events: inThread("pond") });
      yield* machines.recordT3CodeVersion({ machineId, version: null });

      assert.deepEqual(yield* report(undefined, { version: null }), nothingDue);
      assert.deepEqual(yield* shown(session), { title: "Prune the orchard", link: null });
    }),
  ),
);

test(
  "a title T3 Code hasn't chosen yet and a link to anywhere else are left out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown } = yield* threadLibrary;
      const session = yield* record({ events: [prompt("Plan it"), ...inThread("orchard")] });

      for (const link of [
        "javascript:alert(1)",
        "http://app.t3.codes/threads/shed/orchard",
        "https://app.t3.codes.example.test/threads/shed/orchard",
        "https://app.t3.codes/settings",
        "https://app.t3.codes/threads/shed/orchard?next=/",
        "https://app.t3.codes/threads/../settings",
        "https://app.t3.codes/threads/%2e%2e/settings",
      ]) {
        yield* report(found("orchard", "New thread", link));
        assert.deepEqual(yield* shown(session), { title: "Plan it", link: null }, link);
      }
    }),
  ),
);

test(
  "a session that reads its own thread's settings is matched, and one that reads another's isn't",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown } = yield* threadLibrary;

      const reading = (thread: string, input: Readonly<Record<string, string>>) =>
        toolCall(
          "t3_thread_configure",
          JSON.stringify(input),
          JSON.stringify({ threadId: thread, modelSelection: {}, runtimeMode: "full-access" }),
          randomUUID(),
        );

      const own = yield* record({ events: reading("orchard", {}) });
      const other = yield* record({ events: reading("pond", { threadId: "pond" }) });

      assert.deepEqual(yield* report(), ask("orchard", own));
      assert.deepEqual(yield* report(found("orchard", "Prune the orchard")), nothingDue);
      assert.equal((yield* shown(own)).link, linkTo("orchard"));
      assert.equal((yield* shown(other)).link, null);
    }),
  ),
);

test(
  "a machine is asked and believed only about sessions it recorded, whose agent is still collected",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, machines, machineId } = yield* threadLibrary;
      const elsewhere = yield* record({ machine: randomUUID(), events: inThread("pond") });

      assert.deepEqual(yield* report(), nothingDue);
      yield* report(found("pond", "Someone else's thread"));
      assert.deepEqual(yield* shown(elsewhere), { title: null, link: null });

      yield* record({ events: inThread("--base-dir=/tmp") });
      assert.deepEqual(yield* report(), nothingDue);

      const session = yield* record({ events: inThread("orchard") });

      assert.deepEqual(yield* report(), ask("orchard", session));
      yield* machines.setSessionCollection({ machineId, tool: "codex", enabled: false });
      assert.deepEqual(yield* report(found("orchard", "Prune the orchard")), nothingDue);
      assert.deepEqual(yield* shown(session), { title: null, link: null });
    }),
  ),
);

test(
  "a thread names its sessions from a tool that's no longer collected",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, change, machines, machineId } = yield* threadLibrary;
      const session = yield* record({ events: inThread("orchard") });

      yield* record({ tool: "claude-code", events: inThread("orchard") });

      const [claude] = yield* change(
        (sql) => sql`select source_session from history_sessions where source_tool='claude-code'`,
      );

      yield* machines.setSessionCollection({ machineId, tool: "claude-code", enabled: false });
      assert.deepEqual(
        yield* report(),
        ask("orchard", session, { tool: "claude-code", session: String(claude?.source_session) }),
      );
    }),
  ),
);

test(
  "a session moves with its latest thread, and keeps what T3 Code said when it's read again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, add, change, describer } = yield* threadLibrary;
      const session = yield* record({ events: inThread("orchard") });

      yield* report(found("orchard", "Prune the orchard"));
      yield* add(session, inThread("pond"));
      assert.deepEqual(yield* report(), ask("pond", session));
      yield* report(found("pond", "Drain the pond"));

      yield* change((sql) => sql`update history_sessions set read_events=0`);
      yield* describer.describeUnread;

      assert.deepEqual(yield* shown(session), { title: "Drain the pond", link: linkTo("pond") });
      assert.deepEqual(yield* report(), nothingDue);
    }),
  ),
);

test(
  "a fork is matched by its own calls, not those it copied from another thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, add, change, describer } = yield* threadLibrary;
      const copied = inThread("orchard", "copied");
      const original = yield* record({ events: [prompt("Plan it"), ...copied] });
      const fork = yield* record({ events: [prompt("Plan it"), ...copied] });

      yield* change(
        (sql) =>
          sql`update history_sessions set fork_seen_at=now(),read_events=0 where session=${fork}`,
      );
      yield* describer.describeUnread;
      yield* report(found("orchard", "Prune the orchard"));

      assert.equal((yield* shown(original)).link, linkTo("orchard"));
      assert.deepEqual(yield* shown(fork), { title: "Plan it", link: null });

      yield* add(fork, inThread("pond"));
      yield* report(found("pond", "Drain the pond"));
      assert.deepEqual(yield* shown(fork), { title: "Drain the pond", link: linkTo("pond") });
      assert.equal((yield* shown(original)).title, "Prune the orchard");
    }),
  ),
);

test(
  "the latest copy of a conversation takes its thread from the newest copy that has one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, change, describer, time } = yield* threadLibrary;
      const copied = inThread("orchard", "copied");
      const first = yield* record({ events: [prompt("Plan it"), ...copied] });
      const second = yield* record({ at: time(1), events: [prompt("Plan it"), ...copied] });
      const latest = yield* record({ at: time(2), events: [prompt("Plan it"), ...copied] });

      yield* change(
        (sql) => sql`update history_sessions set read_events=0,fork_seen_at=now(),
            copy_of=case when session=${second} then ${latest}::uuid end
          where session in (${second},${latest})`,
      );
      yield* change(
        (sql) => sql`update history_sessions set copy_of=${latest} where session=${first}`,
      );
      yield* describer.describeUnread;
      yield* report(found("orchard", "Prune the orchard"));

      for (const session of [first, second, latest]) {
        assert.deepEqual(yield* shown(session), {
          title: "Prune the orchard",
          link: linkTo("orchard"),
        });
      }
    }),
  ),
);

test(
  "a copy left on a machine that's gone lends its title but not its link",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, change, describer, time } = yield* threadLibrary;
      const copied = inThread("orchard", "copied");
      const first = yield* record({ events: [prompt("Plan it"), ...copied] });
      const latest = yield* record({ at: time(1), events: [prompt("Plan it"), ...copied] });

      yield* change(
        (sql) =>
          sql`update history_sessions set read_events=0,fork_seen_at=now() where session=${latest}`,
      );
      yield* change(
        (sql) => sql`update history_sessions set copy_of=${latest} where session=${first}`,
      );
      yield* describer.describeUnread;
      yield* report(found("orchard", "Prune the orchard"));
      assert.equal((yield* shown(latest)).link, linkTo("orchard"));

      yield* change(
        (sql) => sql`update history_sessions set machine=${randomUUID()} where session=${first}`,
      );
      assert.deepEqual(yield* shown(latest), { title: "Prune the orchard", link: null });
    }),
  ),
);

test(
  "a client that can't read the copy a thread was found in learns neither its title nor its link",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, change, describer, time, ...hub } = yield* threadLibrary;
      const copied = inThread("orchard", "copied");
      const first = yield* record({ events: [prompt("Plan it"), ...copied] });
      const latest = yield* record({ at: time(1), events: [prompt("Plan it"), ...copied] });

      yield* change(
        (sql) =>
          sql`update history_sessions set read_events=0,fork_seen_at=now() where session=${latest}`,
      );
      yield* change(
        (sql) => sql`update history_sessions set copy_of=${latest},
            assigned_project=${hub.otherProject} where session=${first}`,
      );
      yield* describer.describeUnread;
      yield* report(found("orchard", "Prune the orchard"));
      assert.equal((yield* shown(first)).title, "Prune the orchard");

      yield* hub.limitReader([hub.project]);
      assert.deepEqual(yield* shown(latest), { title: "Plan it", link: null });

      const { sessions } = yield* hub.reader.client("Sessions", { startedBy: null });
      assert.deepEqual(
        sessions.map(({ title }) => title),
        ["Plan it"],
      );
    }),
  ),
);

test(
  "deleting a session deletes what T3 Code said about its thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, change, rpc, owner } = yield* threadLibrary;
      const session = yield* record({ events: inThread("orchard") });

      yield* report(found("orchard", "Prune the orchard"));
      yield* rpc(owner, { _tag: "Purge", session, otherCopies: 0 });

      assert.deepEqual(yield* change((sql) => sql`select title from history_threads`), []);
    }),
  ),
);

test(
  "a message sent from a script identifies the current thread until the recipient is deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, owner, rpc, time } = yield* threadLibrary;
      const message = "Inspect the north orchard's water supply and find the blocked sprinkler.";

      const script = `store("started", await tools.mcp__t3_code__t3_thread_launch({
        workspaceStrategy: { type: "root" }, message: ${JSON.stringify(message)}
      }))`;

      const starter = yield* record({
        events: [
          prompt("Plan it"),
          { kind: "call", name: "exec", call: "launch", at: time(1), body: script },
          { kind: "result", call: "launch", body: "" },
        ],
      });

      const child = yield* record({
        at: time(2),
        events: [prompt(sentFromThread("orchard", message))],
      });

      assert.deepEqual(yield* report(), ask("orchard", starter));
      yield* report(found("orchard", "Prune the orchard"));
      assert.deepEqual(yield* shown(starter), {
        title: "Prune the orchard",
        link: linkTo("orchard"),
      });
      yield* rpc(owner, { _tag: "Purge", session: child, otherCopies: 0 });
      assert.deepEqual(yield* shown(starter), { title: "Plan it", link: null });
    }),
  ),
);

test(
  "a message match never supplies a restricted reader with a thread title or link",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, shown, limitReader, project, time, reader, add } =
        yield* threadLibrary;

      const message =
        "Act as the review sub-agent for this task.\n\nInspect the north orchard's water supply and find the blocked sprinkler.";

      const starter = yield* record({
        events: [
          prompt("Plan it"),
          {
            kind: "call",
            call: "launch",
            at: time(1),
            name: "t3_thread_launch",
            body: JSON.stringify({ message }),
          },
        ],
      });

      const child = yield* record({
        at: time(2),
        events: [prompt(sentFromThread("orchard", message))],
      });

      assert.deepEqual(yield* report(), nothingDue);
      yield* add(starter, [
        { kind: "result", call: "launch", body: '{"threadId":"orchard-child"}' },
      ]);
      assert.deepEqual(yield* report(), ask("orchard", starter));
      yield* report(found("orchard", "Private garden plan"));
      const search = () => reader.client("Search", { text: "Plan it", session: starter });
      const page = () => reader.client("Session", { session: starter });
      assert.equal((yield* page()).session.title, "Private garden plan");
      assert.match((yield* search()).hits, [{ session: starter, title: "Private garden plan" }]);
      assert.deepEqual(yield* shown(starter), {
        title: "Private garden plan",
        link: linkTo("orchard"),
      });
      assert.equal(
        (yield* reader.client("Sessions", { text: "Private garden plan" })).sessions.length,
        1,
      );

      yield* limitReader([project]);
      assert.deepEqual(yield* shown(starter), { title: "Plan it", link: null });
      assert.equal((yield* page()).session.title, "Plan it");
      assert.match((yield* search()).hits, [{ session: starter, title: "Plan it" }]);
      assert.match((yield* reader.client("Outline", { session: child })).session.startedBy, {
        session: starter,
        title: "Plan it",
      });
      assert.equal(
        (yield* reader.client("Sessions", { text: "Private garden plan" })).sessions.length,
        0,
      );
      assert.match((yield* reader.client("Sessions", { startedBy: null })).sessions, [
        { session: starter, title: "Plan it" },
      ]);
    }),
  ),
);

test(
  "extra events in a fork cannot move a copied call past the original's latest thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, report, time, change, describer } = yield* threadLibrary;
      const task = "Inspect the north orchard's water supply and find the blocked sprinkler.";

      const call = {
        kind: "call",
        call: "send",
        at: time(1),
        name: "delegate_task",
        body: JSON.stringify({ task }),
      };

      const result = { kind: "result", call: "send", body: '{"taskId":"helper"}' };
      const starter = yield* record({ events: [call, result, ...inThread("new")] });

      const fork = yield* record({
        events: [prompt("One"), prompt("Two"), prompt("Three"), prompt("Four"), call, result],
      });

      yield* change(
        (sql) =>
          sql`update history_sessions set fork_seen_at=now(),read_events=0 where session=${fork}`,
      );
      yield* describer.describeUnread;
      yield* record({ at: time(2), events: [prompt(sentFromThread("old", task))] });
      assert.deepEqual(yield* report(), ask("new", starter));
    }),
  ),
);

test(
  "a purged sender cannot expose its private thread through another project's identical request",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        record,
        report,
        shown,
        limitReader,
        project,
        otherProject,
        owner,
        rpc,
        time,
        reader,
      } = yield* threadLibrary;

      const task = "Inspect the north orchard's water supply and find the blocked sprinkler.";

      const delegate = (title: string) => {
        const call = randomUUID();

        return [
          prompt(title),
          {
            kind: "call",
            call,
            name: "delegate_task",
            body: JSON.stringify({ task }),
            at: time(2),
          },
          { kind: "result", call, body: '{"taskId":"helper"}' },
        ];
      };

      const visible = yield* record({ events: delegate("Public task") });

      const hidden = yield* record({
        at: time(1),
        project: otherProject,
        events: delegate("Private task"),
      });

      const child = yield* record({
        at: time(3),
        project: otherProject,
        events: [prompt(sentFromThread("garden", task))],
      });

      assert.deepEqual(yield* report(), nothingDue);
      yield* rpc(owner, { _tag: "Purge", session: hidden, otherCopies: 0 });
      assert.deepEqual(yield* report(), ask("garden", visible));
      yield* report(found("garden", "Private garden"));
      assert.deepEqual(yield* shown(visible), { title: "Private garden", link: linkTo("garden") });

      yield* limitReader([project]);
      assert.equal(
        (yield* Effect.flip(reader.client("Outline", { session: child })))._tag,
        "Denied",
      );
      const names = yield* rpc(owner, { _tag: "FindNames", text: "Private garden" });
      assert.match(names.value, { sessions: [{ session: visible, title: "Private garden" }] });
      assert.deepEqual(yield* shown(visible), { title: "Public task", link: null });
      assert.deepEqual((yield* reader.client("Sessions", { text: "Private garden" })).sessions, []);
    }),
  ),
);
