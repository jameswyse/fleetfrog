import { randomUUID } from "node:crypto";

import { Array, Effect, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import {
  handedOver,
  sentFromThread,
  wrappedForDeepSeek,
  wrappedForGrok,
  wrappedRequest,
} from "./apps/testT3Prompts.ts";
import { hubSessionId } from "./recordingId.ts";
import { common, header, line, origin, setup } from "./testHistory.ts";
import { sessionLibrary, workshop } from "./testSessions.ts";

import type { Schema } from "effect";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { HistoryRead, SessionId } from "@fleetfrog/protocol/domain/history";

import type { RecordedSession } from "./testSessions.ts";

const time = (minute: number) => new Date(Date.UTC(2026, 8, 1, 0, minute)).toISOString();

const toolCall = (name: string, body: string, result: string) => {
  const call = randomUUID();

  return [
    { kind: "call", call, name, body },
    { kind: "result", call, body: result },
  ];
};

const threadCall = (thread: string) =>
  toolCall(
    "mcp__t3-code__orchestrator_capabilities",
    "{}",
    JSON.stringify({ parentThreadId: thread, inheritedProviderInstanceId: "codex" }),
  );

const counts = { input: 1000, cached: 0, output: 1000, reasoning: 0 };

const response = (minute: number) => ({
  kind: "usage",
  at: time(minute),
  model: "gpt-6.2-sol",
  request: null,
  last: counts,
  total: counts,
});

const prompt = (body: string) => ({ kind: "user", body });

const inThread = (thread: string, from: number, until: number): RecordedSession => ({
  at: time(from),
  events: [
    prompt(`Plan the ${thread}`),
    response(from + 1),
    ...threadCall(thread),
    { kind: "assistant", body: "Planned.", at: time(until) },
  ],
});

const sentFrom = (thread: string, at: number, request = "Drain the pond"): RecordedSession => ({
  at: time(at),
  events: [
    prompt(
      `[T3 Code: the agent in T3 thread "${thread}" sent this message, not the user.]\n\n${request}`,
    ),
    response(at + 1),
  ],
});

const takesOver = (thread: string, from: number, until: number): RecordedSession => ({
  at: time(from),
  events: [
    prompt(handedOver(thread, 12)),
    response(from + 1),
    { kind: "assistant", body: "Carried on.", at: time(until) },
  ],
});

const unknownStarter = { kind: "app", session: null, title: null } as const;

const startedBy = (client: Client, session: typeof SessionId.Type) =>
  client("Session", { session }).pipe(Effect.map((page) => page.session.startedBy));

test(
  "a session started through an app sits beneath the one that started it, with its own costs",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, usageCounter } = yield* sessionLibrary;
      const { client } = reader;
      const [starter] = yield* record([inThread("orchard", 0, 30)]);

      const alone = yield* usageCounter.countStale.pipe(
        Effect.andThen(client("Outline", { session: starter })),
      );

      const [first, second] = yield* record([sentFrom("orchard", 10), sentFrom("orchard", 20)]);
      assert(second);

      const [grandchild] = yield* record([
        { at: time(21), parent: second, events: [response(25)] },
      ]);

      yield* usageCounter.countStale;

      const list = (parent: typeof SessionId.Type | null) =>
        client("Sessions", { startedBy: parent }).pipe(
          Effect.map(({ sessions }) => sessions.map(Struct.pick(["session", "title", "started"]))),
        );

      assert.deepEqual(yield* list(null), [
        { session: starter, title: "Plan the orchard", started: 2 },
      ]);
      assert.deepEqual(yield* list(starter), [
        { session: second, title: "Drain the pond", started: 1 },
        { session: first, title: "Drain the pond", started: 0 },
      ]);
      assert.deepEqual(yield* list(second), [{ session: grandchild, title: null, started: 0 }]);
      assert.deepEqual(yield* startedBy(client, first), {
        kind: "app",
        session: starter,
        title: "Plan the orchard",
      });

      const outline = yield* client("Outline", { session: starter });
      assert.match(outline, { session: { started: 2 }, subagents: 0 });
      assert(alone.cost !== null);
      assert.deepEqual(outline.cost, alone.cost);

      const totals = yield* client("StartedTotals", { session: starter });

      const [firstCost, secondCost] = yield* Effect.forEach([first, second], (session) =>
        client("Outline", { session }).pipe(Effect.map(({ cost }) => cost)),
      );

      assert(firstCost && secondCost && secondCost.known > firstCost.known);

      const run = {
        kind: "app",
        title: "Drain the pond",
        tool: "codex",
        machine: workshop,
      } as const;

      assert.match(totals, [
        {
          ...run,
          session: first,
          startedBy: null,
          startedAt: time(10),
          activeAt: time(11),
          working: [{ from: time(10), to: time(11) }],
          cost: firstCost,
        },
        {
          ...run,
          session: second,
          startedBy: null,
          startedAt: time(20),
          activeAt: time(21),
          working: [{ from: time(20), to: time(21) }],
          cost: secondCost,
        },
        {
          ...run,
          kind: "subagent",
          title: null,
          session: grandchild,
          startedBy: second,
        },
      ]);
    }),
  ),
);

test(
  "a prompt sent from a thread names the session that ran there at the time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;

      const [earlier, later] = yield* record([
        inThread("orchard", 0, 10),
        inThread("orchard", 20, 40),
      ]);

      const [told] = yield* record([
        {
          at: time(5),
          events: [15, 30].map((minute) => ({
            ...prompt(sentFromThread("orchard", "Drain the pond")),
            at: time(minute),
          })),
        },
      ]);

      const { prompts } = yield* client("Outline", { session: told });

      assert(earlier && later);

      assert.match(
        prompts,
        [earlier, later].map((session) => ({
          sender: {
            kind: "agent" as const,
            app: "T3 Code",
            session: { session, title: "Plan the orchard", tool: "codex" as const },
          },
        })),
      );
    }),
  ),
);

test(
  "a prompt names no session when its time is missing, two could have sent it, or a grant can't read the sender",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, limitReader, project, otherProject } = yield* sessionLibrary;
      const { client } = reader;

      const [, sender] = yield* record([
        inThread("orchard", 0, 5),
        { ...inThread("orchard", 6, 30), project: otherProject },
        inThread("pond", 0, 30),
        inThread("pond", 1, 29),
      ]);

      assert(sender);

      const [told] = yield* record([
        {
          at: time(5),
          events: [
            { ...prompt(sentFromThread("orchard", "Prune the pears")), at: time(10) },
            { ...prompt(sentFromThread("pond", "Drain the pond")), at: time(11) },
            prompt(sentFromThread("orchard", "Pick the plums")),
          ],
        },
      ]);

      const sessions = client("Outline", { session: told }).pipe(
        Effect.map(({ prompts }) =>
          prompts.map((sent) =>
            sent.sender?.kind === "agent" ? (sent.sender.session?.session ?? null) : "nobody",
          ),
        ),
      );

      assert.deepEqual(yield* sessions, [sender, null, null]);

      yield* limitReader([project]);
      assert.deepEqual(yield* sessions, [null, null, null]);
    }),
  ),
);

test(
  "an outline places each session beneath the prompt that started it, and says which prompts agents sent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;
      const sent = (minute: number, body: string) => ({ ...prompt(body), at: time(minute) });

      const [starter] = yield* record([
        {
          at: time(0),
          events: [
            sent(0, "Plan the orchard"),
            response(1),
            ...threadCall("orchard"),
            sent(15, sentFromThread("pond", "The pond is drained")),
            sent(
              16,
              'Delegated task "Drain the pond" [completed] in child thread pond-1. It is empty.',
            ),
            sent(
              30,
              '[T3 Code: scheduled task "Rounds" sent this prompt, not the user typing in this chat.]\n\nCheck the gate',
            ),
            { kind: "assistant", body: "Checked.", at: time(60) },
          ],
        },
      ]);

      const [first, second] = yield* record([sentFrom("orchard", 10), sentFrom("orchard", 20)]);
      const [helper] = yield* record([{ at: time(40), parent: starter }]);
      assert(second);
      const outline = yield* client("Outline", { session: starter });

      assert.match(outline.prompts, [
        { ordinal: 1, at: time(0), fromAgent: false, text: "Plan the orchard" },
        {
          ordinal: 5,
          at: time(15),
          fromAgent: true,
          sender: { kind: "agent", app: "T3 Code", session: null },
          text: "The pond is drained",
        },
        { ordinal: 6, at: time(16), fromAgent: true, sender: { kind: "app", app: "T3 Code" } },
        {
          ordinal: 7,
          at: time(30),
          fromAgent: false,
          sender: { kind: "app", app: "T3 Code" },
          text: "Check the gate",
        },
      ]);
      assert.equal(outline.prompts[0]?.sender, undefined);

      assert.match(outline.started, [
        { session: first, title: "Drain the pond", prompt: 1 },
        { session: second, title: "Drain the pond", prompt: 6 },
        { session: helper, prompt: 7 },
      ]);
      assert.equal(outline.startingPrompt, null);

      const [prompted] = yield* record([
        {
          at: time(0),
          events: [sent(0, "Plan the orchard"), sent(10, sentFromThread("pond", ""))],
        },
      ]);

      const [unplaced] = yield* record([{ at: time(12), parent: prompted }]);
      const textless = yield* client("Outline", { session: prompted });
      const backlink = (yield* client("Outline", { session: unplaced })).startingPrompt;
      assert.match(textless.prompts, [{ text: "Plan the orchard" }]);
      assert(backlink && backlink.ordinal > (textless.prompts[0]?.ordinal ?? 0));
      assert.match(textless.started, [{ session: unplaced, prompt: backlink.ordinal }]);

      const [ready] = yield* record([{ at: time(0), events: [sent(5, "Plan the orchard")] }]);
      const [early] = yield* record([{ at: time(1), parent: ready }]);
      const { started } = yield* client("Outline", { session: ready });
      assert.match(started, [{ session: early, prompt: null }]);
      assert.equal((yield* client("Outline", { session: early })).startingPrompt, null);

      assert.match(yield* client("Outline", { session: second }), {
        prompts: [{ fromAgent: true }],
        started: [],
        startingPrompt: { ordinal: 6 },
      });
    }),
  ),
);

test(
  "a session names the tools of the sessions it started, leaving out those a reader can't open",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, limitReader, project, otherProject } = yield* sessionLibrary;
      const { client } = reader;

      const [starter] = yield* record([
        inThread("orchard", 0, 30),
        { ...sentFrom("orchard", 10), tool: "claude-code" },
        { ...sentFrom("orchard", 11), tool: "claude-code" },
        sentFrom("orchard", 12),
        { ...sentFrom("orchard", 13), tool: "pi", project: otherProject },
        { ...inThread("pond", 14, 30), tool: "claude-code" },
        { ...sentFrom("pond", 20), tool: "opencode", project: otherProject },
      ]);

      const readable = { started: 3, startedTools: ["claude-code", "codex"] } as const;

      const listed = (search: HistoryRead["Sessions"]) =>
        client("Sessions", { ...search, startedBy: null }).pipe(
          Effect.map(({ sessions }) => sessions.find(({ session }) => session === starter)),
        );

      assert.match(yield* listed({}), { started: 4, startedTools: ["claude-code", "codex", "pi"] });
      assert.match(yield* listed({ projects: [project] }), readable);

      yield* limitReader([project]);
      assert.match(yield* listed({}), readable);
      assert.match(yield* client("Session", { session: starter }), { session: readable });

      const { sessions } = yield* client("Sessions", { startedBy: null });
      assert.match(
        sessions.map(({ startedTools }) => startedTools),
        [[], ["claude-code", "codex"]],
      );
    }),
  ),
);

test(
  "a project's recent sessions show the latest work, even when another session started it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, record } = yield* sessionLibrary;
      const [starter] = yield* record([inThread("orchard", 0, 30)]);
      const work = sentFrom("orchard", 10);

      const [child] = yield* record([
        {
          ...work,
          events: [...(work.events ?? []), { kind: "assistant", body: "Drained.", at: time(50) }],
        },
      ]);

      yield* record([{ at: time(55), parent: child }]);

      assert.match(yield* reader.client("RecentSessions", { project }), [
        { session: child, startedBy: { kind: "app", session: starter, title: "Plan the orchard" } },
        { session: starter, startedBy: null },
      ]);
    }),
  ),
);

test(
  "a nested session is found by search and by filters its starter doesn't match",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, otherProject } = yield* sessionLibrary;
      const { client } = reader;
      const [starter] = yield* record([inThread("orchard", 0, 30)]);
      const [child] = yield* record([{ ...sentFrom("orchard", 10), project: otherProject }]);
      const expected = { kind: "app", session: starter, title: "Plan the orchard" } as const;

      const found = yield* client("Sessions", { startedBy: null, projects: [otherProject] });
      assert.match(found.sessions, [{ session: child, startedBy: expected }]);

      const { hits } = yield* client("Search", { text: "Drain the pond" });
      assert.match(hits, [{ session: child, title: "Drain the pond", startedBy: expected }]);

      const searched = yield* client("Sessions", { text: "Drain the pond" });
      assert.match(searched.sessions, [{ session: child, startedBy: expected }]);

      const { sessions } = yield* client("Sessions", { startedBy: null });
      assert.match(sessions, [{ session: starter, started: 1 }]);
    }),
  ),
);

test(
  "a starter that can't be told apart, or isn't held, is reported as unknown",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;
      const [first] = yield* record([inThread("orchard", 0, 30)]);

      const [child, stranger] = yield* record([
        sentFrom("orchard", 10),
        sentFrom("nobody-holds-this", 10),
      ]);

      assert(stranger);
      assert.match(yield* startedBy(client, child), { session: first });
      assert.deepEqual(yield* startedBy(client, stranger), unknownStarter);

      yield* record([inThread("orchard", 1, 29)]);
      assert.deepEqual(yield* startedBy(client, child), unknownStarter);

      const { sessions } = yield* client("Sessions", { startedBy: null });
      assert.equal(sessions.length, 2);
    }),
  ),
);

test(
  "of the copies a fork leaves behind, the one running at the time is the starter",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const child = sentFrom("orchard", 40);

      const forkedLater = {
        ...inThread("orchard", 0, 90),
        events: [...threadCall("orchard"), response(60)],
      };

      const [, running, , placed] = yield* record([
        inThread("orchard", 0, 30),
        inThread("orchard", 31, 50),
        forkedLater,
        child,
      ]);

      assert(running && placed);
      assert.match(yield* startedBy(reader.client, placed), { session: running });
    }),
  ),
);

test(
  "a session is placed at once when its starter had finished before it began",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const [starter] = yield* record([inThread("orchard", 0, 9)]);
      const [child] = yield* record([sentFrom("orchard", 10)]);

      assert.match(yield* startedBy(reader.client, child), { session: starter });
    }),
  ),
);

test(
  "when every session of a thread had finished, the last one active is the starter, unless two tie",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [, last, child] = yield* record([
        { ...inThread("orchard", 0, 5), tool: "claude-code" },
        inThread("orchard", 6, 9),
        sentFrom("orchard", 10),
      ]);

      assert(last && child);
      assert.match(yield* startedBy(reader.client, child), { session: last });

      yield* record([inThread("orchard", 7, 9)]);
      assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);
    }),
  ),
);

test(
  "a copy of a conversation leaves what the conversation already started beneath it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, copyFinder } = yield* sessionLibrary;
      const conversation = inThread("orchard", 0, 30);
      const [starter] = yield* record([conversation]);
      const [child] = yield* record([sentFrom("orchard", 10)]);

      const [copy] = yield* record([
        {
          ...conversation,
          events: [
            ...(conversation.events ?? []),
            { kind: "assistant", body: "Carried on.", at: time(40) },
          ],
        },
      ]);

      assert.match(yield* startedBy(reader.client, child), { session: starter });

      yield* copyFinder.findCopies;
      const { sessions } = yield* reader.client("Sessions", { startedBy: null });
      assert.match(sessions, [{ session: copy, started: 1 }]);
    }),
  ),
);

test(
  "a session that arrives before its starter is placed once the starter is collected",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const [child] = yield* record([sentFrom("orchard", 10)]);
      assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);

      const [starter] = yield* record([inThread("orchard", 0, 30)]);
      assert.match(yield* startedBy(reader.client, child), { session: starter });
    }),
  ),
);

test(
  "sessions that each claim the other started them never form a loop",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const claiming = (own: string, sender: string, at: number): RecordedSession => ({
        at: time(at),
        events: [
          ...(sentFrom(sender, at).events ?? []),
          ...threadCall(own),
          { kind: "assistant", body: "Done.", at: time(60) },
        ],
      });

      const [earlier, later, east, west] = yield* record([
        claiming("north", "south", 0),
        claiming("south", "north", 10),
        claiming("east", "west", 20),
        claiming("west", "east", 20),
      ]);

      assert(later && east && west);
      assert.match(yield* startedBy(reader.client, later), { session: earlier });

      for (const unplaced of [earlier, east, west]) {
        assert.deepEqual(yield* startedBy(reader.client, unplaced), unknownStarter);
      }

      const [itself] = yield* record([claiming("mirror", "mirror", 30)]);
      assert.deepEqual(yield* startedBy(reader.client, itself), unknownStarter);
    }),
  ),
);

test(
  "a claimed thread never reaches another person's session, or one a grant can't read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, users, limitReader, project, otherProject, database } =
        yield* sessionLibrary;

      const { client } = reader;

      const { id: stranger } = yield* users.create({
        email: Email.make("stranger@example.test"),
        displayName: "Stranger",
        passwordHash: null,
        role: "admin",
      });

      yield* record([{ ...inThread("orchard", 0, 30), owner: stranger }]);
      const [child] = yield* record([sentFrom("orchard", 10)]);
      assert.deepEqual(yield* startedBy(client, child), unknownStarter);

      const [starter] = yield* record([{ ...inThread("orchard", 0, 30), project: otherProject }]);
      assert.match(yield* startedBy(client, child), { session: starter });

      yield* limitReader([project]);
      assert.deepEqual(yield* startedBy(client, child), unknownStarter);

      const { sessions } = yield* client("Sessions", { startedBy: null });
      assert.match(sessions, [{ session: child, startedBy: unknownStarter }]);
      assert.equal(
        (yield* client("Sessions", { startedBy: starter }).pipe(Effect.flip))._tag,
        "Denied",
      );

      const placed = yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`select 1 from history_sessions where owner=${stranger} and started_by is not null`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(placed, []);
    }),
  ),
);

test(
  "a subagent that names its conversation's thread isn't mistaken for the starter",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const [starter] = yield* record([inThread("orchard", 0, 30)]);
      yield* record([{ ...inThread("orchard", 1, 29), parent: starter }]);
      const [child] = yield* record([sentFrom("orchard", 10)]);

      assert.match(yield* startedBy(reader.client, child), { kind: "app", session: starter });
    }),
  ),
);

test(
  "purging a starter keeps the sessions it started and erases what linked them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, owner, record, rpc, database } = yield* sessionLibrary;
      const { client } = reader;
      const [starter] = yield* record([inThread("orchard", 0, 30)]);
      const [child] = yield* record([sentFrom("orchard", 10)]);
      const [grandchild] = yield* record([sentFrom("orchard", 12)]);

      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: starter, otherCopies: 0 })).outcome,
        "Success",
      );

      const { sessions } = yield* client("Sessions", { startedBy: null });
      assert.deepEqual(sessions.map(Struct.pick(["session", "startedBy"])), [
        { session: grandchild, startedBy: unknownStarter },
        { session: child, startedBy: unknownStarter },
      ]);

      const kept = yield* SqlClient.SqlClient.use(
        (sql) => sql`select title,sender,started_by,responded_at,read_events,
            (select count(*)::int from history_threads) as threads
          from history_sessions where session=${starter}`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(kept, [
        {
          title: null,
          sender: null,
          started_by: null,
          responded_at: null,
          read_events: 0,
          threads: 0,
        },
      ]);
    }),
  ),
);

test(
  "a title the agent gives its own thread replaces the prompt, and later ones replace it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const rename = (input: Readonly<Record<string, string>>) =>
        toolCall(
          "mcp__t3-code__t3_thread_update",
          JSON.stringify(input),
          JSON.stringify({ threadId: input["threadId"] ?? "orchard", action: "update" }),
        );

      const script = `const { done } = await tools.mcp__t3_code__t3_thread_update({ title: "Replace the \\"north\\" valve" });\ntext(done);`;

      const [claude, codex, garbled, quoted] = yield* record([
        {
          tool: "claude-code",
          events: [
            prompt("Work on ABC-12"),
            ...rename({ title: "ABC-12: drain the pond" }),
            ...rename({ title: "ABC-12: drain and refill the pond" }),
            ...rename({ threadId: "another", title: "Someone else's work" }),
          ],
        },
        { events: [prompt("Work on ABC-13"), ...toolCall("exec", script, "true")] },
        {
          tool: "claude-code",
          events: [prompt("Work on ABC-14"), ...rename({ title: "Drain\u0000the \ud83d pond" })],
        },
        {
          events: [
            prompt("Explain the tools"),
            ...toolCall(
              "exec",
              "text(await tools.apply_patch(`*** Update File: ${file}\n+ tools.mcp__t3_code__t3_thread_update({ title: 'Wrong' })`))",
              "Done",
            ),
          ],
        },
      ]);

      assert(codex && garbled && quoted);

      const title = (session: typeof SessionId.Type) =>
        reader.client("Session", { session }).pipe(Effect.map((page) => page.session.title));

      assert.equal(yield* title(claude), "ABC-12: drain and refill the pond");
      assert.equal(yield* title(codex), 'Replace the "north" valve');
      assert.equal(yield* title(garbled), "Drain the \ufffd pond");
      assert.equal(yield* title(quoted), "Explain the tools");
    }),
  ),
);

test(
  "a script shows which thread it ran in only when it calls an app's tool and one thread answers",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const updated = (thread: string) => JSON.stringify({ threadId: thread, action: "updated" });

      const update = (input: string) => `await tools.mcp__t3_code__t3_thread_update(${input});`;
      const list = "tools.mcp__t3_code__t3_thread_list({ limit: 5 })";
      const listed = (thread: string) => JSON.stringify({ threads: [], currentThreadId: thread });

      const scripts = [
        ["listed", `text(await ${list})`, listed("listed")],
        [
          "nested",
          update('{ action: "rename", title: "Plan {A}" }'),
          JSON.stringify({ text: updated("nested") }),
        ],
        ["named", update('{ threadId: "named", title: "Plan" }'), updated("named")],
        [
          "several",
          update('{ threadId: "other", title: "Else" }') + update('{ title: "Plan" }'),
          updated("several") + updated("other"),
        ],
        [
          "hidden",
          update('{ title: "Plan" }') + update('{ threadId: "hidden", title: "Else" }'),
          updated("hidden"),
        ],
        [
          "spread",
          `const target = { threadId: "spread" };${update('{ ...target, title: "Else" }')}`,
          updated("spread"),
        ],
        ["computed", update('{ ["threadId"]: "computed", title: "Else" }'), updated("computed")],
        ["expression", update('{ title: "Else" } && target'), updated("expression")],
        ["searched", "rg t3_thread_update src", updated("searched")],
        [
          "quoted",
          `text(await tools.exec_command({ cmd: "rg '${list}' logs" }))`,
          listed("quoted"),
        ],
        [
          "template",
          `${update('{ title: "Plan" }')}text(\`\${"\`"}\${${update('{ threadId: "template", title: "Else" }').slice(0, -1)}}\`)`,
          updated("template"),
        ],
        ["comment", `// Don't call ${list}\ntext(read("log"))`, listed("comment")],
      ] as const;

      const starters = yield* record(
        Array.map(scripts, ([, script, result]) => ({
          at: time(0),
          events: [
            response(1),
            ...toolCall("exec", script, `Output:\n${result}`),
            { kind: "assistant", body: "Done.", at: time(30) },
          ],
        })),
      );

      const children = yield* record(Array.map(scripts, ([thread]) => sentFrom(thread, 10)));
      const placed = yield* Effect.forEach(children, (id) => startedBy(reader.client, id));

      assert.deepEqual(
        placed.map((starter) => starter?.session),
        [starters[0], starters[1], ...Array.makeBy(scripts.length - 2, () => null)],
      );
    }),
  ),
);

test(
  "a script that calls an app's tools through a helper shows which thread it ran in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const updated = (thread: string) => JSON.stringify({ threadId: thread, action: "rename" });

      const helper =
        "store('t3', `async (name, args) => (await tools['mcp__t3_code__' + name](args)).structuredContent`);";

      const scripts = [
        [
          "stored",
          `${helper}const t3 = eval(load('t3'));text(await t3('t3_thread_update', { action: "rename", title: "Drain the pond" }))`,
          updated("stored"),
        ],
        [
          "loaded",
          `text(await eval(load("t3"))("t3_thread_list", { limit: 5 }))`,
          JSON.stringify({ threads: [], currentThreadId: "loaded" }),
        ],
        [
          "other",
          `${helper}text(await t3("t3_thread_update", { threadId: "other", title: "Else" }))`,
          updated("other"),
        ],
        [
          "twice",
          `await t3("t3_thread_update", { title: "Plan" });await t3("t3_thread_update", { threadId: "twice" })`,
          updated("twice"),
        ],
        [
          "listed",
          `text(ALL_TOOLS.filter(({ name }) => name.endsWith("t3_thread_update")))`,
          updated("listed"),
        ],
        [
          "quoted",
          `text(await tools.exec_command({ cmd: 'rg \\'t3("t3_thread_update", { title: "Plan" })\\' logs' }))`,
          updated("quoted"),
        ],
      ] as const;

      const starters = yield* record(
        Array.map(scripts, ([, script, result]) => ({
          at: time(0),
          events: [
            prompt("Plan the garden"),
            response(1),
            ...toolCall("exec", script, `Output:\n${result}`),
            { kind: "assistant", body: "Done.", at: time(30) },
          ],
        })),
      );

      const children = yield* record(Array.map(scripts, ([thread]) => sentFrom(thread, 10)));
      const placed = yield* Effect.forEach(children, (id) => startedBy(reader.client, id));

      assert.deepEqual(
        placed.map((starter) => starter?.session),
        [starters[0], starters[1], ...Array.makeBy(scripts.length - 2, () => null)],
      );
      assert.equal(placed[0]?.title, "Drain the pond");
    }),
  ),
);

test(
  "a session that takes a thread over from another provider is the one its later prompts came from",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [before, after, wrapped] = yield* record([
        { ...inThread("orchard", 0, 20), tool: "claude-code" },
        takesOver("orchard", 30, 60),
        {
          tool: "deepseek",
          at: time(30),
          events: [
            prompt(wrappedForDeepSeek(handedOver("meadow", 12))),
            response(31),
            { kind: "assistant", body: "Carried on.", at: time(60) },
          ],
        },
      ]);

      const [early, late, inMeadow] = yield* record([
        sentFrom("orchard", 10),
        sentFrom("orchard", 40),
        sentFrom("meadow", 40),
      ]);

      assert(after && wrapped && late && inMeadow);

      const starter = (session: typeof SessionId.Type) =>
        startedBy(reader.client, session).pipe(Effect.map((by) => by?.session));

      assert.equal(yield* starter(early), before);
      assert.equal(yield* starter(late), after);
      assert.equal(yield* starter(inMeadow), wrapped);
    }),
  ),
);

test(
  "a message about another thread doesn't show which thread a session ran in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const messages = [
        handedOver("orchard", 12, "merge_back / fork_delta_summary"),
        `Why does this appear?\n\n${handedOver("orchard", 12)}`,
        sentFromThread("orchard", handedOver("orchard", 12)),
      ];

      const [child] = yield* record([
        sentFrom("orchard", 40),
        ...messages.map((message) => ({
          at: time(0),
          events: [
            prompt(message),
            response(1),
            { kind: "assistant", body: "Done.", at: time(60) },
          ],
        })),
      ]);

      assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);
    }),
  ),
);

test(
  "a longer upload adds to what is known, and a replaced file starts again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, describer } = yield* setup;
      const { client } = reader;
      const session = (event: Schema.JsonObject) => line(Struct.assign(common, event));
      const sender = { ...key, session: randomUUID() };
      const child = { ...key, session: randomUUID() };

      const upload = (
        recording: typeof sender,
        events: readonly string[],
        from = { pieces: 0, chain: "" },
        target = events.length,
      ) =>
        history
          .append(machineId, { ...recording, position: from, target, pieces: events })
          .pipe(Effect.tap(() => describer.describeUnread));

      const opening = [
        header,
        session({ ...prompt("Plan the orchard"), at: time(0) }),
        session(response(1)),
      ];

      const first = yield* upload(sender, opening, position, 6);
      assert(first._tag === "Position");
      yield* upload(child, [
        header,
        ...(sentFrom("orchard", 10).events ?? []).map((event) =>
          session(Struct.assign({ at: time(10) }, event)),
        ),
      ]);

      const starters = client("Sessions", { startedBy: null }).pipe(
        Effect.map(({ sessions }) => sessions.map(({ title, started }) => [title, started])),
      );

      assert.deepEqual(yield* starters, [
        ["Drain the pond", 0],
        ["Plan the orchard", 0],
      ]);

      const rest = [...threadCall("orchard"), { kind: "assistant", body: "Done", at: time(20) }];
      yield* upload(sender, rest.map(session), first.position, 6);
      assert.deepEqual(yield* starters, [["Plan the orchard", 1]]);

      yield* upload(sender, [
        header,
        session({ ...prompt("Paint the shed"), at: time(0) }),
        ...Array.makeBy(5, (minute) => session(response(minute + 1))),
      ]);
      assert.deepEqual(yield* starters, [
        ["Drain the pond", 0],
        ["Paint the shed", 0],
      ]);
    }),
  ),
);

test(
  "DeepSeek sessions nest beneath what started them, and a fork stays at the top level",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, describer } = yield* setup;
      const { client } = reader;
      const native = NativeSessionId.make(randomUUID());

      const attempt = (minute: number) => ({
        kind: "usage",
        at: time(minute),
        request: null,
        last: null,
        total: null,
        response: {
          message: `attempt-${minute}`,
          uncached: null,
          cached: null,
          cacheWrite: null,
          output: null,
          reasoning: null,
        },
      });

      const upload = Effect.fnUntraced(function* (
        events: readonly Schema.JsonObject[],
        link: { readonly parent?: string; readonly forkedFrom?: string } = {},
        session: string = randomUUID(),
      ) {
        const reply = yield* history.append(machineId, {
          ...key,
          tool: "deepseek",
          session,
          origin: { ...origin, ...link },
          position,
          target: events.length + 1,
          pieces: [header, ...events.map((event) => line(Struct.assign(common, event)))],
        });

        assert.equal(reply._tag, "Position");
      });

      yield* upload(
        [
          { ...prompt("Plan the orchard"), at: time(0) },
          attempt(1),
          ...threadCall("orchard"),
          { kind: "assistant", body: "Planned.", at: time(30) },
        ],
        {},
        native,
      );
      yield* upload([{ ...prompt("Count the fish"), at: time(5) }], { parent: native });
      yield* upload([
        {
          ...prompt(
            '[T3 Code: the agent in T3 thread "orchard" sent this message, not the user.]\n\nDrain the pond',
          ),
          at: time(10),
        },
        attempt(11),
      ]);
      yield* upload([{ ...prompt("Try a smaller pump"), at: time(40) }], { forkedFrom: native });
      yield* describer.describeUnread;

      const list = (starter: typeof SessionId.Type | null) =>
        client("Sessions", { startedBy: starter }).pipe(
          Effect.map(({ sessions }) =>
            sessions.map((item) => [item.title, item.started, item.startedBy?.kind]),
          ),
        );

      assert.deepEqual(yield* list(null), [
        ["Try a smaller pump", 0, undefined],
        ["Plan the orchard", 2, undefined],
      ]);
      assert.deepEqual(yield* list(hubSessionId("deepseek", { session: native, subagent: null })), [
        ["Drain the pond", 0, "app"],
        ["Count the fish", 0, "subagent"],
      ]);
    }),
  ),
);

test(
  "a session that is still uploading while it is described keeps its title and starter",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, describer, database } = yield* setup;
      const child = { ...key, session: randomUUID(), target: 3 };
      const opened = yield* history.append(machineId, { ...child, position, pieces: [header] });
      assert(opened._tag === "Position");

      yield* overlapWrites(
        history.append(machineId, {
          ...child,
          position: opened.position,
          pieces: (sentFrom("orchard", 10).events ?? []).map((event) =>
            line(Struct.assign({ ...common, at: time(10) }, event)),
          ),
        }),
        describer.describeUnread,
      ).pipe(Effect.provide(database));

      const { sessions } = yield* reader.client("Sessions", {});

      assert.deepEqual(
        sessions.filter(({ prompts }) => prompts > 0).map(Struct.pick(["title", "startedBy"])),
        [{ title: "Drain the pond", startedBy: unknownStarter }],
      );
    }),
  ),
);

test(
  "Grok Build keeps its recorded title when the opening prompt identifies another session as the starter",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, history, machineId, key, position, reader, describer } =
        yield* sessionLibrary;

      const [starter] = yield* record([inThread("orchard", 0, 30)]);

      const pieces = [
        line({
          ...common,
          kind: "session",
          body: origin.folder,
          at: time(10),
          sourceTitle: "Pump repair",
        }),
        line({
          ...common,
          ...prompt(
            '[T3 Code: the agent in T3 thread "orchard" sent this message, not the user.]\n\nDrain the pond',
          ),
        }),
      ];

      yield* history.append(machineId, {
        ...key,
        tool: "grok-build",
        position,
        target: pieces.length,
        pieces,
      });
      yield* describer.describeUnread;
      const { sessions } = yield* reader.client("Sessions", { startedBy: starter });
      assert.match(sessions, [{ tool: "grok-build", title: "Pump repair" }]);
    }),
  ),
);

const task = "Check the pump in the north shed and report which valve supplies the orchard.";

const delegation = (message: string, minute: number | null = 3) => {
  const [call, result] = toolCall(
    "delegate_task",
    JSON.stringify({ task: message }),
    '{"taskId":"helper"}',
  );

  assert(call && result);

  return [{ ...call, at: minute === null ? null : time(minute) }, result];
};

test(
  "a delegated request identifies its sender across machines and links earlier siblings",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, owner, rpc, limitReader, project, otherProject } =
        yield* sessionLibrary;

      const message = task.repeat(50);

      const [sibling, child] = yield* record([
        sentFrom("pump", 5, "Continue"),
        {
          tool: "deepseek",
          machine: randomUUID(),
          at: time(10),
          events: [
            prompt(
              wrappedRequest(
                sentFromThread("pump", "Act as the review sub-agent for this task.\n\n" + message),
              ),
            ),
          ],
        },
      ]);

      assert(child);

      const script =
        'text((await tools.mcp__t3_code__t3_thread_update({action:"rename",title:"Pump"})).structuredContent?.title)';

      const [starter] = yield* record([
        {
          project: otherProject,
          at: time(0),
          events: [response(1), ...toolCall("exec", script, "Pump"), ...delegation(message)],
        },
      ]);

      for (const session of [sibling, child]) {
        assert.match(yield* startedBy(reader.client, session), { session: starter, title: "Pump" });
      }

      yield* rpc(owner, { _tag: "Move", session: starter, from: otherProject, project });
      yield* limitReader([project]);
      assert.deepEqual(yield* startedBy(reader.client, sibling), unknownStarter);
      yield* rpc(owner, { _tag: "Purge", session: child, otherCopies: 0 });
      const placed = yield* reader.client("Sessions", { startedBy: null });
      assert.match(placed.sessions, [{ session: sibling, startedBy: unknownStarter }]);
    }),
  ),
);

test(
  "a failed send on another copy rules out the call even when only the original is reread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, database, describer } = yield* sessionLibrary;
      const original = { at: time(0), events: [prompt("Plan the orchard"), ...delegation(task)] };
      const [starter] = yield* record([original]);

      const change = <A, E>(effect: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
        SqlClient.SqlClient.use(effect).pipe(Effect.provide(database));

      const responded = change(
        (sql) =>
          sql`select responded_at=${time(3)} as sent from history_sessions where session=${starter}`,
      );

      assert.deepEqual(yield* responded, [{ sent: true }]);
      const [child] = yield* record([sentFrom("pump", 10, task)]);
      assert.match(yield* startedBy(reader.client, child), { session: starter });
      const [copy] = yield* record([original]);

      yield* change(
        (
          sql,
        ) => sql`insert into history_activity(owner,session,source,reader,kind,key,event,details)
          select owner,session,'log',1,'tool',call,ordinal,'{"outcome":"failed"}'
          from history_thread_evidence where session=${copy} and sent_at is not null`,
      );
      yield* change(
        (sql) => sql`update history_sessions set read_events=0 where session=${starter}`,
      );
      yield* describer.describeUnread;
      assert.deepEqual(yield* responded, [{ sent: null }]);
      assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);
    }),
  ),
);

test(
  "a copied call counts once and a different sender withdraws the match until purged",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, owner, rpc, copyFinder, database, describer } = yield* sessionLibrary;
      const calls = [...delegation(task), ...delegation(task, 4)];
      const original = { at: time(0), events: [prompt("Plan the orchard"), response(1), ...calls] };
      const [starter] = yield* record([original]);
      const [child] = yield* record([sentFrom("pump", 10, task)]);
      const check = () => startedBy(reader.client, child);
      assert.match(yield* check(), { session: starter });

      const [copy, fork] = yield* record(
        Array.map(["Copy", "Fork"] as const, (body) => ({
          ...original,
          events: [...original.events, { kind: "assistant", body, at: time(12) }],
        })),
      );

      assert(fork);

      const change = <A, E>(effect: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
        SqlClient.SqlClient.use(effect).pipe(Effect.provide(database));

      yield* change(
        (sql) => sql`update history_sessions set fork_seen_at=now(),read_events=0
        where session in (${copy},${fork})`,
      );
      yield* describer.describeUnread;
      yield* copyFinder.findCopies;
      assert.match(yield* check(), { session: starter });

      const [conflict] = yield* record([sentFrom("other", 12, task)]);
      assert.deepEqual(yield* check(), unknownStarter);
      assert.deepEqual(yield* startedBy(reader.client, conflict), unknownStarter);
      yield* rpc(owner, { _tag: "Purge", session: conflict, otherCopies: 0 });
      assert.match(yield* check(), { session: starter });

      const [other] = yield* record([{ at: time(0), events: [response(1), ...delegation(task)] }]);
      assert.deepEqual(yield* check(), unknownStarter);
      yield* rpc(owner, { _tag: "Purge", session: other, otherCopies: 0 });
      assert.match(yield* check(), { session: starter });

      yield* change(
        (sql) => sql`update history_events set body='New instructions'
        where session=${child} and prompt`,
      );
      yield* change((sql) => sql`update history_sessions set read_events=0 where session=${child}`);
      yield* describer.describeUnread;
      const [sibling] = yield* record([sentFrom("pump", 15)]);
      assert.deepEqual(yield* startedBy(reader.client, sibling), unknownStarter);
    }),
  ),
);

test(
  "short, partial, untimed, late and other owners' messages never identify a thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, users } = yield* sessionLibrary;

      const { id } = yield* users.create({
        email: Email.make("gardener@example.test"),
        displayName: "Gardener",
        passwordHash: null,
        role: "admin",
      });

      const long = task.repeat(30) + " Check the west shed.";
      yield* record([
        { owner: id, at: time(0), events: [response(1), ...delegation(task)] },
        {
          at: time(0),
          events: [
            response(1),
            ...delegation("continue"),
            ...delegation(long),
            ...delegation(task, 10),
            ...delegation(task, null),
          ],
        },
      ]);

      const children = yield* record([
        sentFrom("pond", 10, "continue"),
        sentFrom("pond", 10, task),
        sentFrom("pond", 10, long + " Check the south shed too."),
      ]);

      for (const child of children) {
        assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);
      }

      const [short, late] = yield* record([
        { at: time(10), events: [prompt("continue")] },
        { at: time(10), events: [prompt(task)] },
      ]);

      assert(late);
      assert.equal(yield* startedBy(reader.client, short), null);
      assert.equal(yield* startedBy(reader.client, late), null);
    }),
  ),
);

test(
  "the full shorter request must match, even when an app changes its notice or Claude records only a command",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, owner, rpc, limitReader, otherProject, project } =
        yield* sessionLibrary;

      const instructions = task.repeat(8);
      const brief = "Inspect the shed. Use /check\n" + instructions;

      const command =
        "<command-message>check</command-message>\n<command-name>/check</command-name>\n<command-args>" +
        instructions +
        "</command-args>";

      const [prefixed, tail, unrelated] = yield* record([
        { at: time(10), events: [prompt("Forwarded from the orchard.\n" + brief)] },
        { at: time(10), tool: "claude-code", events: [prompt(command)] },
        { at: time(10), events: [prompt("Inspect the gate. " + instructions)] },
      ]);

      assert(tail && unrelated);
      const check = (session: typeof SessionId.Type) => startedBy(reader.client, session);
      assert.equal(yield* check(tail), null);

      const [starter] = yield* record([
        {
          at: time(0),
          project: otherProject,
          machine: randomUUID(),
          events: [...delegation(brief), ...delegation(brief, 4)],
        },
      ]);

      assert.match(yield* check(prefixed), { session: starter });
      assert.match(yield* check(tail), { session: starter });
      assert.equal(yield* check(unrelated), null);

      const [other] = yield* record([
        { at: time(1), events: delegation("Another plan. Use /check " + instructions) },
      ]);

      assert.equal(yield* check(tail), null);
      assert.match(yield* check(prefixed), { session: starter });
      yield* rpc(owner, { _tag: "Purge", session: other, otherCopies: 0 });
      assert.match(yield* check(tail), { session: starter });
      yield* limitReader([project]);
      assert.equal(yield* check(tail), null);
      assert.equal((yield* reader.client("Sessions", { startedBy: null })).sessions.length, 3);
    }),
  ),
);

test(
  "a footer after the app's instructions is outside a DeepSeek or Grok request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const footer = "Remember to return the tools.";
      const request = "A new introduction.\n\n" + task;
      const [starter] = yield* record([{ at: time(0), events: delegation(task) }]);

      for (const wrap of [wrappedForDeepSeek, wrappedForGrok]) {
        const body = wrap(request).replace(
          "</pull_request_linking>",
          "</pull_request_linking>\n" + footer,
        );

        const [child] = yield* record([{ at: time(10), events: [prompt(body)] }]);
        assert.match(yield* startedBy(reader.client, child), { session: starter });
      }
    }),
  ),
);

test(
  "a forwarded brief identifies the session that passed on the complete request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const brief = "Send this assignment to the gardener. " + task;

      const [first, relay, child] = yield* record([
        { at: time(0), events: delegation(brief) },
        { at: time(5), events: [prompt(brief), ...delegation(task, 7)] },
        sentFrom("gardener", 10, task),
      ]);

      assert(relay && child);
      assert.match(yield* startedBy(reader.client, relay), { session: first });
      assert.match(yield* startedBy(reader.client, child), { session: relay });
    }),
  ),
);

test(
  "conflicting thread names rule out the same send across introductions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, owner, rpc } = yield* sessionLibrary;
      const [sender] = yield* record([{ at: time(0), events: delegation(task) }]);

      const [one, bare] = yield* record([
        sentFrom("pond", 10, "Work by the pond. " + task),
        { at: time(12), events: [prompt("From the orchard. " + task)] },
      ]);

      assert(bare);
      assert.match(yield* startedBy(reader.client, bare), { session: sender });

      const [two] = yield* record([sentFrom("shed", 11, "Work from the barn. " + task)]);
      assert.deepEqual(yield* startedBy(reader.client, one), unknownStarter);
      assert.deepEqual(yield* startedBy(reader.client, two), unknownStarter);
      assert.equal(yield* startedBy(reader.client, bare), null);

      yield* rpc(owner, { _tag: "Purge", session: two, otherCopies: 0 });
      assert.match(yield* startedBy(reader.client, bare), { session: sender });
    }),
  ),
);

test(
  "a scratchpad without its own starter keeps a direct message match",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, database, describer } = yield* sessionLibrary;

      const [starter, child] = yield* record([
        { at: time(0), events: delegation(task) },
        { at: time(10), events: [prompt(task)] },
      ]);

      assert(child);
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set read_events=0,
          folder=${`/tmp/claude-1000/-home-pond/${randomUUID()}/scratchpad/work`} where session=${child}`,
      ).pipe(Effect.provide(database));
      yield* describer.describeUnread;
      assert.match(yield* startedBy(reader.client, child), { session: starter });
    }),
  ),
);

test(
  "an opening shared by two sends stays ambiguous across uploads until one is removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, owner, rpc, database, describer } = yield* sessionLibrary;
      const [first] = yield* record([{ at: time(0), events: delegation("First plan. " + task) }]);
      const [child] = yield* record([sentFrom("pond", 10, task)]);
      assert.match(yield* startedBy(reader.client, child), { session: first });

      const [other] = yield* record([{ at: time(1), events: delegation("Second plan. " + task) }]);
      assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);

      yield* SqlClient.SqlClient.use((sql) =>
        sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
          select owner,session,events,'assistant','Done',false,'{}' from history_sessions where session=${first}`.pipe(
          Effect.andThen(
            sql`update history_sessions set events=events+1,target=target+1 where session=${first}`,
          ),
        ),
      ).pipe(Effect.provide(database));
      yield* describer.describeUnread;
      assert.deepEqual(yield* startedBy(reader.client, child), unknownStarter);

      yield* rpc(owner, { _tag: "Purge", session: other, otherCopies: 0 });
      assert.match(yield* startedBy(reader.client, child), { session: first });
    }),
  ),
);

test(
  "forked sends share one stored request until the last copy is purged",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, account, owner, rpc, database } = yield* sessionLibrary;

      const requests = SqlClient.SqlClient.use(
        (sql) =>
          sql`select body from history_thread_messages where owner=${account} and body=${task}`,
      ).pipe(Effect.provide(database));

      const sends = delegation(task);

      const [first, second] = yield* record([
        { at: time(0), events: sends },
        { at: time(0), events: [...sends, response(5)] },
      ]);

      assert(second);
      assert.deepEqual(yield* requests, [{ body: task }]);
      yield* rpc(owner, { _tag: "Purge", session: second, otherCopies: 0 });
      assert.deepEqual(yield* requests, [{ body: task }]);
      yield* rpc(owner, { _tag: "Purge", session: first, otherCopies: 0 });
      assert.deepEqual(yield* requests, []);
    }),
  ),
);

test(
  "purging a session removes the request text of one that has since become its subagent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, account, owner, rpc, database } = yield* sessionLibrary;

      const [main, helper] = yield* record([
        { at: time(0) },
        { at: time(1), events: delegation(task) },
      ]);

      assert(main);

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set parent=${main} where session=${helper}`,
      ).pipe(Effect.provide(database));

      yield* rpc(owner, { _tag: "Purge", session: main, otherCopies: 0 });

      const requests = yield* SqlClient.SqlClient.use(
        (sql) => sql`select body from history_thread_messages where owner=${account}`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(requests, []);
    }),
  ),
);
