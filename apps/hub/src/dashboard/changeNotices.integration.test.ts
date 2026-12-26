import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { claudeResponse, header } from "../history/testHistory.ts";
import { librarySetup } from "../library/testLibrary.ts";

test(
  "an item that leaves the trash by itself, and a file that disappears, reach the owner's page",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, openPage, dashboard, save, libraryDirectory, libraryUpkeep, sql } =
        yield* librarySetup;

      yield* save({ "lid.md": "# Lid\n" });
      const expired = yield* save({ "hinge.md": "# Hinge\n" });
      yield* dashboard("TrashFromLibrary", { item: expired.item, version: null });
      yield* sql`update library_items set trashed_at=now()-interval '31 days'
        where trashed_at is not null`;
      const page = yield* openPage(owner);

      yield* page.hears("saves", libraryUpkeep.sweep);

      yield* Effect.promise(() =>
        fs
          .rm(path.join(libraryDirectory, "items"), { recursive: true })
          .then(() => fs.mkdir(path.join(libraryDirectory, "items"))),
      );
      yield* page.hears("saves", libraryUpkeep.checkFiles);
    }),
  ),
);

test(
  "what an agent saves reaches its owner's page, and nobody else's",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, owner, openPage, project, grant, save, signIn } = yield* librarySetup;
      const other = yield* signIn("other");
      const ownersPage = yield* openPage(owner);
      const othersPage = yield* openPage(other);

      yield* ownersPage.hears(
        "saves",
        editor.client("Record", {
          commandId: randomUUID(),
          projectId: project,
          kind: "decision",
          title: "Oak for the lids",
          explanation: "Pine warped in the damp.",
        }),
      );
      yield* ownersPage.hears("saves", save({ "lid.md": "# Lid\n" }));

      yield* othersPage.hears("clients", grant(other, "read"));
      assert.equal((yield* othersPage.heard).includes("saves"), false);
    }),
  ),
);

test(
  "each thing the hub works out about a session reaches its owner's page, and nobody else's",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* librarySetup;
      const other = yield* hub.signIn("other");

      for (const session of [randomUUID(), randomUUID()]) {
        yield* hub.history.append(hub.machineId, {
          ...hub.claude,
          session,
          position: hub.position,
          target: 2,
          pieces: [header, claudeResponse("one", "2026-06-03T10:00:00Z", 40)],
        });
      }

      yield* hub.describer.describeUnread;
      yield* hub.copyFinder.findCopies;
      yield* hub.callPreparer.prepareStale;
      yield* hub.usageCounter.countStale;

      const ownersPage = yield* hub.openPage(hub.owner);
      const othersPage = yield* hub.openPage(other);
      const { sql } = hub;
      const oneSession = sql`session=(select min(session::text)::uuid from history_sessions)`;

      for (const [undone, redo] of [
        ["read_events=0", hub.describer.describeUnread],
        ["compared_events=0", hub.copyFinder.findCopies],
        ["calls_prepared_from=null", hub.callPreparer.prepareStale],
        ["counted_chain=null", hub.usageCounter.countStale],
      ] as const) {
        const undo = sql`update history_sessions set ${sql.literal(undone)} where ${oneSession}`;
        yield* ownersPage.hears("sessions", Effect.andThen(undo, redo));
      }

      yield* othersPage.hears("clients", hub.grant(other, "read"));
      const heard = yield* othersPage.heard;
      assert.equal(heard[0], "repositoryLayout");
      assert(heard.slice(1).every((topic) => topic === "clients"));
    }),
  ),
);

test(
  "deleting a session from one page reaches the sessions and records on the owner's other pages",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* librarySetup;
      yield* hub.history.append(hub.machineId, {
        ...hub.claude,
        position: hub.position,
        target: 1,
        pieces: [header],
      });
      yield* hub.describer.describeUnread;
      yield* hub.copyFinder.findCopies;
      yield* hub.callPreparer.prepareStale;
      yield* hub.usageCounter.countStale;
      const page = yield* hub.openPage(hub.owner);
      const { length } = yield* page.heard;

      yield* page.hears(
        "sessions",
        hub.dashboard("Purge", { session: hub.claude.session, otherCopies: 0 }),
      );
      assert((yield* page.heard).slice(length).includes("saves"));
    }),
  ),
);

test(
  "what a machine reports about its sessions and limits reaches its owner's page, and nobody else's",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, openPage, agent, asMachine, grant, signIn } = yield* librarySetup;
      const other = yield* signIn("other");
      const ownersPage = yield* openPage(owner);
      const othersPage = yield* openPage(other);

      yield* ownersPage.hears(
        "sessions",
        agent.ReportSessions({ counts: [{ tool: "codex", found: 3, collected: 2 }] }, asMachine),
      );
      yield* ownersPage.hears("limits", agent.ReportLimits({ homes: [] }, asMachine));

      yield* othersPage.hears("clients", grant(other, "read"));
      const heard = yield* othersPage.heard;
      assert.equal(heard[0], "repositoryLayout");
      assert(heard.slice(1).every((topic) => topic === "clients"));
    }),
  ),
);
