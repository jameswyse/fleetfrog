import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId, SubagentId } from "@fleetfrog/protocol/domain/history";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { hubSessionId } from "../recordingId.ts";
import { common, line, origin, setup } from "../testHistory.ts";

import type { HistoryOrigin } from "@fleetfrog/protocol/agent/history";
import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { HistoryRead, HistoryTool, SessionId } from "@fleetfrog/protocol/domain/history";
import type { SessionActivity } from "@fleetfrog/protocol/domain/sessionActivity";

type Tool = Extract<SessionActivity, { kind: "tool" }>;
type Work = Omit<Tool, "kind" | "key"> & { readonly key?: Tool["key"] };

interface Recording extends Partial<typeof HistoryOrigin.Encoded> {
  readonly tool?: HistoryTool;
  readonly said?: string;
  readonly subagentOf?: string;
  readonly work?: readonly Work[];
}

const home = "/home/sam";
const clone = `${home}/orchard`;
const secondClone = `${home}/spare`;
const goneWorktree = `${home}/.t3/worktrees/orchard/ripe`;
const linkedWorktree = `${clone}/.worktrees/plum`;
const pond = `${home}/pond`;
const hiddenWorktree = `${pond}/.worktrees/reed`;
const secondPond = `${home}/pond-copy`;
const orchardRepository = origin.repository;
const pondRepository = { _tag: "Remote", host: "example.test", path: "pond" } as const;

const minute = (at: number) => `2026-06-10T10:${String(at).padStart(2, "0")}:00.000Z`;

const changed = (...paths: readonly [string, ...string[]]): Pick<Work, "files"> => {
  const [first, ...rest] = paths;
  const file = (path: string) => ({ path, added: 5, removed: 2 });

  return { files: [file(first), ...rest.map(file)] };
};

const edited = (at: number, ...paths: readonly [string, ...string[]]): Work => ({
  at: minute(at),
  event: 1,
  outcome: "ok",
  ...changed(...paths),
});

const orchard = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position, project, create, editor, checkouts, reader } = hub;
  const pondProject = randomUUID();
  yield* create(pondProject, editor.client, "remote:example.test/pond");

  const checkout = (
    path: string,
    identity: typeof orchardRepository | typeof pondRepository = orchardRepository,
    worktree: Checkout["worktree"] = { _tag: "Main" },
  ) =>
    ({
      identity,
      directoryName: "backend",
      path,
      originUrl: null,
      worktree,
      placement: { _tag: "Repositories" },
      github: null,
      scannedAt: hub.now,
      status: { _tag: "Failed", message: "Unreadable" },
    }) as const;

  yield* checkouts.replace({
    machineId,
    checkouts: [
      checkout(clone),
      checkout(secondClone),
      checkout(pond, pondRepository),
      checkout(secondPond, pondRepository),
      checkout(hiddenWorktree, pondRepository, { _tag: "Linked", mainPath: pond }),
      checkout(linkedWorktree, orchardRepository, { _tag: "Linked", mainPath: clone }),
    ],
  });

  const record = Effect.fnUntraced(function* ({
    tool = "claude-code",
    said = "Tidy the basket",
    subagentOf,
    work = [],
    ...place
  }: Recording) {
    const native = subagentOf ?? randomUUID();
    const subagent = subagentOf ? SubagentId.make("helper") : null;
    const recording = { ...key, tool, session: native, subagent };
    const at = minute(0);

    const pieces = [
      line({ ...common, at, kind: "session", body: place.folder ?? clone }),
      line({ ...common, at, kind: "call", body: randomUUID(), call: "patch", name: "Edit" }),
      line({ ...common, at, kind: "user", body: said }),
    ];

    const saved = yield* history.append(machineId, {
      ...recording,
      position,
      target: pieces.length,
      pieces,
      origin: { ...origin, folder: clone, ...place },
    });

    assert(saved._tag === "Position");

    const described = yield* history.activity(machineId, {
      ...recording,
      transcript: saved.position,
      rows: work.map((facts, index) => ({ kind: "tool", key: `edit-${index}`, ...facts })),
    });

    assert.equal(described._tag, "Position");

    return {
      native,
      session: hubSessionId(tool, {
        session: NativeSessionId.make(native),
        subagent,
      }),
    };
  });

  return { ...hub, record, project, pondProject, client: reader.client };
});

const listed = (client: Client, read: HistoryRead["Sessions"]) =>
  client("Sessions", read).pipe(Effect.map(({ sessions }) => sessions.map((one) => one.session)));

const counted = (client: Client, read: HistoryRead["SessionCounts"]) =>
  client("SessionCounts", read).pipe(
    Effect.map((rows) => rows?.reduce((total, { sessions }) => total + sessions, 0)),
  );

const editors = Effect.gen(function* () {
  const hub = yield* orchard;
  const { record } = hub;
  const basket = "src/basket.ts";

  const inClone = yield* record({ work: [edited(1, `${clone}/${basket}`)] });

  const inSecondClone = yield* record({
    folder: secondClone,
    work: [edited(2, `${secondClone}/${basket}`)],
  });

  const inGoneWorktree = yield* record({
    folder: goneWorktree,
    work: [edited(3, `${goneWorktree}/${basket}`)],
  });

  const relative = yield* record({ tool: "pi", work: [edited(4, basket)] });

  const fromPackage = yield* record({
    tool: "pi",
    folder: `${clone}/packages/till/`,
    work: [edited(5, `../../${basket}`)],
  });

  const inPond = yield* record({
    folder: pond,
    repository: pondRepository,
    work: [edited(6, `${pond}/${basket}`)],
  });

  yield* record({ said: `Look at ${clone}/${basket}` });
  yield* record({ work: [{ ...edited(6, `${clone}/${basket}`), outcome: "denied" }] });
  yield* record({
    tool: "codex",
    work: [{ ...edited(6, `${clone}/${basket}`), name: "file-change", outcome: "failed" }],
  });
  const lookalike = yield* record({ work: [edited(7, `${clone}/src/fruit-basket.ts`)] });

  return {
    ...hub,
    ids: {
      inClone: inClone.session,
      inSecondClone: inSecondClone.session,
      inGoneWorktree: inGoneWorktree.session,
      relative: relative.session,
      fromPackage: fromPackage.session,
      inPond: inPond.session,
      lookalike: lookalike.session,
    },
  };
});

const inTheRepository = [
  "fromPackage",
  "relative",
  "inGoneWorktree",
  "inSecondClone",
  "inClone",
] as const;

for (const [name, path, expected] of [
  ["a full path, in every copy of the repository", `${clone}/src/basket.ts`, inTheRepository],
  [
    "a full path in a worktree that no longer exists",
    `${goneWorktree}/src/basket.ts`,
    inTheRepository,
  ],
  ["the end of a path, in any repository", "src/basket.ts", ["inPond", ...inTheRepository]],
  ["a file name", "basket.ts", ["inPond", ...inTheRepository]],
  ["a path under the home folder", "~/pond/src/basket.ts", ["inPond"]],
  ["another file whose name ends the same", "fruit-basket.ts", ["lookalike"]],
  ["part of a name", "asket.ts", []],
  ["a wildcard", "%.ts", []],
  ["a full path nobody edited", `${clone}/src/crate.ts`, []],
] as const) {
  test(
    `sessions that edited a file are found by ${name}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { client, ids } = yield* editors;

        assert.deepEqual(
          yield* listed(client, { edited: path, order: "edited" }),
          expected.map((session) => ids[session]),
        );
        assert.equal(yield* counted(client, { edited: path }), expected.length);
      }),
    ),
  );
}

test(
  "a call that edited one place says which line it was at",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record } = yield* orchard;
      const basket = { path: `${clone}/basket.ts`, added: 5, removed: 2 };
      const crate = { path: `${clone}/crate.ts`, added: 1, removed: 0 };

      const lineOf = Effect.fnUntraced(function* (files: NonNullable<Work["files"]>) {
        const { session } = yield* record({
          work: [{ ...edited(1, basket.path), key: "patch", files }],
        });

        const { editedLine } = yield* client("Event", { session, ordinal: 1, offset: 0 });

        return editedLine;
      });

      assert.equal(yield* lineOf([{ ...basket, line: 98 }]), 98);
      assert.equal(yield* lineOf([basket]), undefined);
      assert.equal(yield* lineOf([{ ...basket, line: 98 }, crate]), undefined);
    }),
  ),
);

test(
  "edits in sessions a client can't read stay out of the list, the counts and the edited files",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, ids, rpc, owner, reader, project } = yield* editors;

      yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      const read = { edited: "src/basket.ts" };

      assert.deepEqual(
        yield* listed(client, { ...read, order: "edited" }),
        inTheRepository.map((session) => ids[session]),
      );
      assert.equal(yield* counted(client, read), inTheRepository.length);
      assert.deepEqual(yield* listed(client, { edited: `${pond}/src/basket.ts` }), []);
      assert.equal(
        (yield* Effect.flip(client("EditedFiles", { session: ids.inPond })))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "a client limited to some projects learns nothing about another repository's checkouts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record, rpc, owner, reader, project } = yield* orchard;
      const { session } = yield* record({ work: [edited(1, `${secondPond}/src/crate.ts`)] });
      const inOtherCopy = { edited: `${pond}/src/crate.ts` };

      const inside = client("EditedFiles", { session }).pipe(
        Effect.map(({ files }) => files.map((file) => file.inside)),
      );

      assert.deepEqual(yield* listed(client, inOtherCopy), [session]);
      assert.deepEqual(yield* inside, ["src/crate.ts"]);

      yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      assert.deepEqual(yield* listed(client, inOtherCopy), []);
      assert.equal(yield* counted(client, inOtherCopy), 0);
      assert.deepEqual(yield* inside, [null]);
      assert.deepEqual(yield* listed(client, { edited: `${secondPond}/src/crate.ts` }), [session]);
    }),
  ),
);

test(
  "another account's session with the same ID stays out of a file's sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record, database } = yield* orchard;
      const { session } = yield* record({ work: [edited(1, `${clone}/src/basket.ts`)] });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const other = randomUUID();
        yield* sql`insert into users(id,email,display_name,role,created_at)
          values (${other},'other@example.test','Other','member',${minute(0)})`;
        yield* sql`insert into history_sessions ${sql.insert({
          owner: other,
          session,
          machine: randomUUID(),
          chain: "a".repeat(64),
          events: 3,
          target: 3,
          started_at: minute(0),
          active_at: minute(0),
          folder: pond,
        })}`;
      }).pipe(Effect.provide(database));

      for (const order of ["edited", "active", "started"] as const) {
        const { sessions } = yield* client("Sessions", { edited: "basket.ts", order });

        assert.deepEqual(
          sessions.map((one) => [one.session, one.folder]),
          [[session, clone]],
        );
      }

      assert.equal(yield* counted(client, { edited: "basket.ts" }), 1);
      assert.equal((yield* client("EditedFiles", { session })).files.length, 1);
    }),
  ),
);

test(
  "a session that edited two files of one name at once shows the later step",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record } = yield* orchard;
      const later = `${clone}/apples/index.ts`;

      yield* record({
        work: [edited(1, `${clone}/pears/index.ts`), { ...edited(1, later), event: 2 }],
      });

      const { sessions } = yield* client("Sessions", { edited: "index.ts" });
      assert.match(sessions, [{ edit: { path: later, ordinal: 2 } }]);
    }),
  ),
);

test(
  "a found session shows its last edit of the file, and pages continue from the time of that edit",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record } = yield* orchard;
      const basket = `${clone}/src/basket.ts`;

      const often = yield* record({ work: [edited(1, basket), edited(9, basket)] });

      const patched = yield* record({
        tool: "codex",
        work: [
          { at: minute(5), call: "patch", name: "file-change", outcome: "ok", ...changed(basket) },
        ],
      });

      const undated = yield* record({ work: [{ outcome: "ok", ...changed(basket) }] });
      const once = yield* record({ work: [edited(3, basket)] });
      const read = { edited: basket, order: "edited", limit: 2 } as const;
      const first = yield* client("Sessions", read);
      assert(first.before !== null);
      const { sessions, before } = yield* client("Sessions", { ...read, before: first.before });

      assert.deepEqual(
        [...first.sessions, ...sessions].map(({ session, edit }) => ({ session, edit })),
        [
          { session: often.session, edit: { path: basket, at: minute(9), ordinal: 1 } },
          { session: patched.session, edit: { path: basket, at: minute(5), ordinal: 1 } },
          { session: once.session, edit: { path: basket, at: minute(3), ordinal: 1 } },
          { session: undated.session, edit: { path: basket, at: null, ordinal: null } },
        ],
      );
      assert.equal(before, null);
    }),
  ),
);

test(
  "a checkout filter distinguishes repositories that used the same folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record, machineId } = yield* orchard;
      const wanted = yield* record({ folder: `${clone}/src` });
      yield* record({ folder: `${clone}/src`, repository: pondRepository });
      yield* record({ folder: secondClone });
      yield* record({ folder: linkedWorktree });
      const checkout = { folder: clone, repository: repositoryKey(orchardRepository) };

      assert.deepEqual(yield* listed(client, { ...checkout, machines: [machineId] }), [
        wanted.session,
      ]);
      assert.deepEqual(yield* listed(client, { ...checkout, text: "basket" }), [wanted.session]);
      assert.equal(yield* counted(client, checkout), 1);
      assert.equal(yield* counted(client, { folder: clone }), 2);
    }),
  ),
);

test(
  "sessions narrow to the folder they started in and the folders inside it, without its worktrees",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record } = yield* orchard;
      const top = yield* record({ folder: goneWorktree });
      const inside = yield* record({ folder: `${goneWorktree}/packages/till` });
      yield* record({ folder: `${goneWorktree}-two` });
      yield* record({ folder: `${goneWorktree}/.claude/worktrees/unripe` });
      const inClone = yield* record({ folder: clone });
      const linked = yield* record({ folder: `${linkedWorktree}/packages/till` });

      assert.deepEqual(
        new Set(yield* listed(client, { folder: goneWorktree })),
        new Set([top.session, inside.session]),
      );
      assert.equal(yield* counted(client, { folder: goneWorktree }), 2);
      assert.equal(yield* counted(client, { folder: `${goneWorktree}/` }), 2);
      assert.deepEqual(yield* listed(client, { folder: clone }), [inClone.session]);
      assert.equal(yield* counted(client, { folder: clone }), 1);
      assert.deepEqual(yield* listed(client, { folder: home }), [inClone.session]);
      assert.deepEqual(yield* listed(client, { folder: linkedWorktree }), [linked.session]);
    }),
  ),
);

test(
  "a folder doesn't show a limited client that a hidden repository has a worktree in it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record, rpc, owner, reader, project } = yield* orchard;
      const { session } = yield* record({ folder: `${hiddenWorktree}/src` });
      assert.deepEqual(yield* listed(client, { folder: pond }), []);

      yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      assert.deepEqual(yield* listed(client, { folder: pond }), [session]);
      assert.equal(yield* counted(client, { folder: pond }), 1);
    }),
  ),
);

test(
  "a session's edited files include its subagents', newest first, with each file's lines and last edit",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, record } = yield* orchard;
      const basket = `${goneWorktree}/src/basket.ts`;
      const crate = `${goneWorktree}/src/crate.ts`;
      const elsewhere = "/tmp/notes.md";

      const main = yield* record({
        folder: goneWorktree,
        work: [edited(1, basket, elsewhere), { ...edited(8, crate), outcome: "denied" }],
      });

      const helper = yield* record({
        folder: goneWorktree,
        subagentOf: main.native,
        parent: main.native,
        work: [edited(4, crate), edited(6, basket)],
      });

      yield* record({ folder: goneWorktree, work: [edited(9, basket)] });

      const last = (session: typeof SessionId.Type, at: number) => ({
        session,
        at: minute(at),
        ordinal: 1,
      });

      const { files, more } = yield* client("EditedFiles", { session: main.session });

      assert.match(files, [
        {
          path: basket,
          inside: "src/basket.ts",
          added: 10,
          removed: 4,
          last: last(helper.session, 6),
        },
        {
          path: crate,
          inside: "src/crate.ts",
          added: 5,
          removed: 2,
          last: last(helper.session, 4),
        },
        { path: elsewhere, inside: null, added: 5, removed: 2, last: last(main.session, 1) },
      ]);
      assert.equal(files.length, 3);
      assert.equal(more, 0);
    }),
  ),
);
