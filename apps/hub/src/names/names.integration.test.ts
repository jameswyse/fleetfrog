import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { librarySetup } from "../library/testLibrary.ts";

const recent = "2026-06-02T00:00:00Z";
const older = "2026-06-01T00:00:00Z";

const namesSetup = Effect.gen(function* () {
  const hub = yield* librarySetup;
  const { sql, save } = hub;
  const isOwner = sql`display_name='owner'`;

  const session = Effect.fnUntraced(function* (
    title: string,
    {
      activeAt = recent,
      parent = null,
      copyOf = null,
    }: Partial<Record<string, string | null>> = {},
  ) {
    const id = SessionId.make(randomUUID());

    yield* sql`insert into history_sessions
        (owner,session,title,events,read_events,compared_events,target,active_at,parent,copy_of)
      select id,${id},${title},1,1,1,1,${activeAt}::timestamptz,${parent}::uuid,${copyOf}::uuid
      from users where ${isOwner}`;

    return id;
  });

  const nameThread = (id: string, title: string) => sql`insert into history_threads
      (owner,thread,session,title,current)
    select id,${`t3-code:${id}`},${id},${title},true from users where ${isOwner}`;

  const item = (title: string) =>
    save({ "notes.md": title }, { to: { _tag: "New", title, project: null } });

  return { ...hub, session, nameThread, item };
});

const none = { sessions: [], items: [], problems: [] };

test(
  "names lists what people can open under a title, whatever its case, and forgives a typing mistake",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, project, session, item } = yield* namesSetup;
      const shown = yield* session("Fix the Lantern pagination");
      yield* session("Subagent on lantern pagination", { parent: shown });
      yield* session("Earlier lantern pagination", { copyOf: shown });

      const current = yield* item("Lantern report");
      const archived = yield* item("Old lantern report");
      yield* editor.client("ArchiveLibraryItem", { item: archived.item });
      const trashed = yield* item("Wrong lantern report");
      yield* dashboard("TrashFromLibrary", { item: trashed.item, version: null });

      const report = (title: string) =>
        editor.client("ReportProblem", { projectId: project, commandId: randomUUID(), title });

      const { recordId: open } = yield* report("The lantern test is flaky");
      const { recordId: fixed } = yield* report("The lantern build fails");
      yield* editor.client("CloseProblem", {
        projectId: project,
        commandId: randomUUID(),
        problem: fixed,
        as: "fixed",
      });

      yield* dashboard("OrganizeLibrary", {
        change: randomUUID(),
        steps: [{ _tag: "SetIcon", id: current.item, icon: "leaf" }],
      });

      for (const text of ["lantern", "LANT", "lantren"]) {
        assert.match(yield* dashboard("FindNames", { text }), {
          sessions: [{ session: shown, title: "Fix the Lantern pagination", tool: "codex" }],
          items: [
            { item: current.item, title: "Lantern report.md", kind: "document", icon: "leaf" },
          ],
          problems: [{ problem: open, title: "The lantern test is flaky", project }],
        });
      }

      assert.match(yield* dashboard("FindNames", { text: "lantern pagination" }), {
        sessions: [{ session: shown }],
        items: [],
        problems: [],
      });
      assert.deepEqual(yield* dashboard("FindNames", { text: "%_" }), none);
    }),
  ),
);

test(
  "the exact title comes first however old it is, then titles that begin with it, then the most recent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, session } = yield* namesSetup;
      const begins = yield* session("Orchard notes", { activeAt: "2026-05-01T00:00:00Z" });
      const earlier = yield* session("Prune the orchard", { activeAt: older });
      const latest = yield* session("Water the orchard");
      const exact = yield* session("Orchard", { activeAt: "2020-01-01T00:00:00Z" });
      const { sessions } = yield* dashboard("FindNames", { text: "orchard" });

      assert.deepEqual(
        sessions.map((found) => found.session),
        [exact, begins, latest, earlier],
      );

      yield* session("Orchard report and notes");
      const phrase = yield* dashboard("FindNames", { text: "orchard no" });
      assert.equal(phrase.sessions.at(0)?.session, begins);
    }),
  ),
);

test(
  "a session renamed in T3 Code is found by its new name only",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, session, nameThread } = yield* namesSetup;
      const latest = yield* session("Have a look at the lantern");
      yield* nameThread(latest, "Harbour redesign");
      const copied = yield* session("Paint the boathouse");
      yield* nameThread(yield* session("Paint it", { copyOf: copied }), "Boathouse colours");

      assert.match(yield* dashboard("FindNames", { text: "harbour" }), {
        sessions: [{ session: latest, title: "Harbour redesign" }],
      });
      assert.match(yield* dashboard("FindNames", { text: "colours" }), {
        sessions: [{ session: copied, title: "Boathouse colours" }],
      });
      assert.deepEqual(yield* dashboard("FindNames", { text: "lantern" }), none);
    }),
  ),
);

test(
  "recent sessions and items are named by ID until they're deleted, and only for their owner",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, signIn, dashboard, editor, session, item } = yield* namesSetup;
      const kept = yield* session("Fix the lantern");
      const purged = yield* session("Purged lantern");
      yield* dashboard("Purge", { session: purged, otherCopies: 0 });
      const archived = yield* item("Lantern report");
      yield* editor.client("ArchiveLibraryItem", { item: archived.item });
      const trashed = yield* item("Wrong lantern report");
      yield* dashboard("TrashFromLibrary", { item: trashed.item, version: null });

      const opened = { sessions: [kept, purged], items: [archived.item, trashed.item] };
      const found = yield* dashboard("ReadNames", opened);

      assert.deepEqual(
        found.sessions.map(({ title }) => title),
        ["Fix the lantern"],
      );
      assert.deepEqual(
        found.items.map(({ title }) => title),
        ["Lantern report.md"],
      );

      const stranger = yield* makeClient({ url, headers: { cookie: yield* signIn("other") } });
      assert.deepEqual(yield* stranger("ReadNames", opened), none);
      assert.deepEqual(yield* stranger("FindNames", { text: "lantern" }), none);
      assert.equal((yield* Effect.flip(editor.client("ReadNames", opened)))._tag, "Denied");
      assert.equal(
        (yield* Effect.flip(editor.client("FindNames", { text: "lantern" })))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "a subagent's session is found by name when the session that started it was never collected",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, session } = yield* namesSetup;
      const alone = yield* session("Mend the lantern", { parent: randomUUID() });

      assert.match(yield* dashboard("FindNames", { text: "mend the lantern" }), {
        sessions: [{ session: alone }],
      });
    }),
  ),
);
