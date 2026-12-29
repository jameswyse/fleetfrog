import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries, recordedEvents } from "../activity/testAuditLog.ts";
import { connect, reply } from "../client/testMcpClient.ts";
import { describe, librarySetup } from "../library/testLibrary.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const deletionSetup = Effect.gen(function* () {
  const library = yield* librarySetup;
  const { editor, save, dashboard } = library;
  const { item } = yield* save({ "lid.md": "one" });
  yield* save({ "lid.md": "two" }, { to: { _tag: "Version", item, expectedVersion: 1 } });
  yield* save({ "lid.md": "three" }, { to: { _tag: "Version", item, expectedVersion: 2 } });
  yield* dashboard("TrashFromLibrary", { item, version: 1 });

  const review = editor.client("Actions", { area: "library-item", target: item });

  const ask = Effect.gen(function* () {
    const { revision } = yield* review;
    assert(revision);

    return yield* editor
      .client("Act", { action: "DeleteLibraryItem", revision, input: { item } })
      .pipe(Effect.flatMap(receiptOf));
  });

  const page = approvalPage({ dashboard: library.socket }, library.owner);

  return { ...library, item, review, ask, page };
});

test(
  "approving erases every version once, including those the client can't see",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, project, item, review, ask, page, sql } = yield* deletionSetup;
      yield* editor.client("Record", {
        projectId: project,
        commandId: randomUUID(),
        title: "The lid fits",
        kind: "result",
        library: { item, version: 2 },
      });
      assert.match((yield* review).current, { versions: [{ version: 3 }, { version: 2 }] });
      assert(!JSON.stringify(yield* review).includes("rash"));
      const { requestId, link } = yield* ask;
      assert.match((yield* editor.client("Actions", { area: "requests" })).current, [
        { requestId, state: "Waiting", link },
      ]);
      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, {
        name: "Lid drawing",
        machine: null,
        problem: null,
        findings: {
          _tag: "DeleteLibraryItem",
          versions: [
            { version: 3, file: "lid.md", trashed: false, isNew: false },
            { version: 2, trashed: false, isNew: false },
            { version: 1, trashed: true, isNew: false },
          ],
          records: [{ kind: "result", title: "The lid fits" }],
        },
      });

      const answers = yield* Effect.all(
        [page.approve(requestId, shown.revision), page.approve(requestId, shown.revision)],
        { concurrency: "unbounded" },
      );

      assert.match(answers, [
        { _tag: "Finished", outcome: null },
        { _tag: "Finished", outcome: null },
      ]);
      assert.equal(
        (yield* Effect.flip(dashboard("LibraryItem", { item })))._tag,
        "LibraryItemMissing",
      );
      assert.deepEqual(yield* dashboard("LibraryTrash", {}), []);
      assert.deepEqual((yield* recordedEvents(sql, ["Library", "Clients"])).slice(-4), [
        "ActionRequested",
        "LibraryTrashed",
        "LibraryErased",
        "ActionApproved",
      ]);
      assert.match((yield* editor.client("Actions", { area: "requests" })).current, [
        { requestId, state: "Done", name: "Lid drawing" },
      ]);
    }),
  ),
);

test(
  "a version saved after the page was opened survives, and is marked as new",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, item, ask, page } = yield* deletionSetup;
      const { requestId } = yield* ask;
      const { revision } = waiting(yield* page.show(requestId));
      yield* save({ "lid.md": "four" }, { to: { _tag: "Version", item, expectedVersion: 3 } });
      const refused = waiting(yield* page.approve(requestId, revision));
      assert.match(refused.findings, {
        versions: [
          { version: 4, isNew: true },
          { version: 3, isNew: false },
          { version: 2 },
          { version: 1 },
        ],
      });
      assert.match(yield* dashboard("LibraryItem", { item }), {
        versions: [{ version: 4 }, { version: 3 }, { version: 2 }],
      });
      yield* dashboard("TrashFromLibrary", { item, version: null });
      assert.equal(
        waiting(yield* page.show(requestId)).problem,
        "This item isn't in the Library any more, or has been archived.",
      );
    }),
  ),
);

test(
  "an item archived or still receiving a version can't be erased",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, start, put, dashboard, item, review, ask, page } = yield* deletionSetup;
      const { requestId } = yield* ask;

      const refusal = Effect.gen(function* () {
        const { revision } = waiting(yield* page.show(requestId));

        return waiting(yield* page.approve(requestId, revision)).problem;
      });

      const upload = yield* start(editor.client, {
        save: randomUUID(),
        to: { _tag: "Version", item, expectedVersion: 3 },
        files: describe({ "lid.md": "four" }),
      });

      assert((yield* refusal)?.includes("still uploading"));
      assert.equal((yield* put(upload.address, "lid.md", "four"))._tag, "Saved");
      assert.equal(waiting(yield* page.show(requestId)).problem, null);
      yield* editor.client("ArchiveLibraryItem", { item });
      assert((yield* refusal)?.includes("archived"));
      assert.equal((yield* Effect.flip(review))._tag, "InvalidAction");
      assert.equal((yield* dashboard("LibraryItem", { item })).title, "Lid drawing");
    }),
  ),
);

test(
  "a renamed item is approved, erased and recorded under the name the person saw",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, item, ask, page, sql } = yield* deletionSetup;
      const { requestId } = yield* ask;
      const before = waiting(yield* page.show(requestId));
      yield* dashboard("EditLibraryItem", { item, title: "Signed contract" });
      const refused = waiting(yield* page.approve(requestId, before.revision));
      assert.equal(refused.name, "Signed contract");
      assert.match(yield* page.approve(requestId, refused.revision), {
        _tag: "Finished",
        name: "Signed contract",
        revision: refused.revision,
      });
      assert.match((yield* recordedEntries(sql, ["Clients"])).at(-1), {
        event: { _tag: "ActionApproved" },
        detail: { name: "Signed contract" },
      });
      assert.match((yield* editor.client("Actions", { area: "requests" })).current, [
        { name: "Signed contract" },
      ]);
    }),
  ),
);

test(
  "readers cannot trash, restore or request erasure of visible or hidden Library versions and items",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, grant, owner, project, create, save, dashboard } =
        yield* librarySetup;

      const outside = randomUUID();
      yield* create(outside, editor.client, "remote:example.test/outside");
      const limited = yield* grant(owner, "read", [project]);
      const { call } = yield* connect(reader.env);

      for (const home of [project, outside]) {
        const { item } = yield* save(
          { "lid.md": "one" },
          {
            to: { _tag: "New", title: "Lid drawing", project: home },
          },
        );

        yield* save({ "lid.md": "two" }, { to: { _tag: "Version", item, expectedVersion: 1 } });
        yield* editor.client("Record", {
          projectId: home === project ? outside : project,
          commandId: randomUUID(),
          kind: "result",
          title: "The lid fits",
          library: { item, version: 1 },
        });

        if (home === project) {
          assert.equal((yield* limited.client("LibraryItem", { item })).item, item);
        } else {
          assert.equal(
            (yield* Effect.flip(limited.client("LibraryItem", { item })))._tag,
            "LibraryItemMissing",
          );
        }

        for (const version of [1, null]) {
          const target = { item, version };
          const args = version === null ? { item } : { item, version };
          const area = version === null ? "library-item" : "library-version";
          const action = version === null ? "DeleteLibraryItem" : "DeleteLibraryVersion";
          assert.equal(
            (yield* Effect.flip(limited.client("TrashFromLibrary", target)))._tag,
            "Denied",
          );
          const refused = yield* call("library-trash", args);
          assert(refused.isError);
          assert.match(reply(refused), { reason: "Denied", message: /doesn't have access/ });
          yield* dashboard("TrashFromLibrary", target);

          const query = { area, target: item };
          const { revision } = yield* editor.client("Actions", query);
          assert(revision);

          for (const { client } of [limited, reader]) {
            assert.equal((yield* Effect.flip(client("RestoreToLibrary", target)))._tag, "Denied");
            assert.equal((yield* Effect.flip(client("EraseFromLibrary", target)))._tag, "Denied");
            assert.equal((yield* Effect.flip(client("Actions", query)))._tag, "Denied");
            assert.equal(
              (yield* Effect.flip(client("Act", { action, revision, input: args })))._tag,
              "Denied",
            );
          }

          const restore = yield* call("library-restore", { ...args, trash: true });
          assert(restore.isError);
          assert.match(reply(restore), { reason: "Denied", message: /doesn't have access/ });
          assert.match(yield* dashboard("LibraryTrash", {}), [target]);
          yield* dashboard("RestoreToLibrary", target);
        }
      }
    }),
  ),
);

test(
  "only a client that can edit the whole Library can ask, and only about its own person's items",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, grant, owner, project, signIn, item, review } = yield* deletionSetup;
      const { revision } = yield* review;
      assert(revision);
      const some = yield* grant(owner, "read", [project]);
      const request = { action: "DeleteLibraryItem", revision, input: { item } };

      for (const { client } of [reader, some]) {
        assert.equal((yield* Effect.flip(client("Act", request)))._tag, "Denied");
        assert.equal(
          (yield* Effect.flip(client("Actions", { area: "library-item", target: item })))._tag,
          "Denied",
        );
      }

      const stranger = yield* grant(yield* signIn("stranger"), "edit");
      const refused = yield* Effect.flip(stranger.client("Act", request));
      assert(refused._tag === "InvalidAction" && refused.reason.includes("library-search"));
      assert.deepEqual((yield* stranger.client("Actions", {})).areas, [
        "confirm-result",
        "problem",
        "project-groups",
        "library-item",
        "delete-project",
        "delete-record",
        "library-version",
        "requests",
      ]);
    }),
  ),
);
