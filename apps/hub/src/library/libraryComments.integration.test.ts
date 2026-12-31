import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { approvalPage, receiptOf, waiting } from "../approvals/testApprovals.ts";
import { librarySetup } from "./testLibrary.ts";

import type { OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";

const setup = Effect.gen(function* () {
  const hub = yield* librarySetup;
  const { project, save, dashboard } = hub;

  const { item: id } = yield* save(
    { "pump.md": "One" },
    { to: { _tag: "New", project, title: "Pump" } },
  );

  const organize = (...steps: readonly [OrganizeStep, ...OrganizeStep[]]) =>
    dashboard("OrganizeLibrary", { change: randomUUID(), steps });

  const add = (text: string, client = dashboard) =>
    client("CommentOnLibrary", { id, action: "add", text }).pipe(
      Effect.map((result) => {
        assert("comment" in result);

        return result.comment;
      }),
    );

  return { ...hub, id, organize, add, comments: dashboard("LibraryComments", { id }) };
});

test(
  "each author can edit their own comment, and editors can resolve and reopen any comment",
  liveEffect(() =>
    Effect.gen(function* () {
      const { id, add, comments, dashboard, owner, editor, grant, reader, signIn, url, save } =
        yield* setup;

      const other = yield* grant(owner, "edit");
      const admin = yield* makeClient({ url, headers: { cookie: yield* signIn("other") } });
      const comment = yield* add("From the agent", editor.client);
      const mine = yield* add("From me");
      const edit = { id, comment, action: "edit", text: "New text" } as const;

      for (const client of [dashboard, other.client, reader.client]) {
        assert.equal((yield* Effect.flip(client("CommentOnLibrary", edit)))._tag, "Denied");
      }

      assert.equal(
        (yield* Effect.flip(admin("LibraryComments", { id })))._tag,
        "LibraryItemMissing",
      );
      assert.equal(
        (yield* Effect.flip(admin("CommentOnLibrary", { id, comment, action: "delete" })))._tag,
        "LibraryItemMissing",
      );
      assert.equal(
        (yield* Effect.flip(reader.client("CommentOnLibrary", { id, comment, action: "resolve" })))
          ._tag,
        "Denied",
      );
      yield* editor.client("CommentOnLibrary", edit);
      yield* other.client("CommentOnLibrary", { id, comment, action: "resolve" });
      const [resolved] = yield* comments;
      assert(resolved?.editedAt && resolved.resolvedAt);
      yield* dashboard("CommentOnLibrary", { id, comment, action: "reopen" });
      yield* save({ "pump.md": "Two" }, { to: { _tag: "Version", item: id, expectedVersion: 1 } });
      assert.match(yield* comments, [
        {
          id: comment,
          version: 1,
          text: "New text",
          resolvedAt: null,
          canEdit: false,
          canResolve: true,
          canDelete: true,
        },
        { id: mine, version: 1, by: { client: null }, canEdit: true },
      ]);
      assert.match(yield* editor.client("LibraryComments", { id }), [
        { canEdit: true, canDelete: true },
        { canEdit: false, canDelete: false },
      ]);
      yield* dashboard("CommentOnLibrary", {
        action: "add",
        id,
        text: "Still relevant",
        version: 1,
      });
      yield* add("Second version");
      assert.equal(
        (yield* Effect.flip(
          dashboard("CommentOnLibrary", { action: "add", id, text: "Missing", version: 3 }),
        ))._tag,
        "LibraryVersionMissing",
      );
      yield* editor.client("CommentOnLibrary", { id, comment, action: "delete" });
      assert.deepEqual(
        (yield* comments).map((c) => c.version),
        [1, 1, 2],
      );
    }),
  ),
);

test(
  "deleting another writer's comment needs approval of the latest text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { id, add, comments, socket, owner, dashboard, editor } = yield* setup;
      const comment = yield* add("Replace this gasket");
      const other = yield* add("Check the drawing", editor.client);

      const ask = editor
        .client("CommentOnLibrary", { id, comment, action: "delete" })
        .pipe(Effect.flatMap(receiptOf));

      const { requestId } = yield* ask;
      assert.equal((yield* ask).requestId, requestId);
      const page = approvalPage({ dashboard: socket }, owner);
      const before = waiting(yield* page.show(requestId));
      assert.match(before.findings, {
        _tag: "DeleteLibraryComment",
        text: "Replace this gasket",
        version: 1,
      });
      yield* dashboard("CommentOnLibrary", { id, comment, action: "edit", text: "Keep it" });
      const after = waiting(yield* page.approve(requestId, before.revision));
      assert.match(after.findings, { text: "Keep it" });
      assert.equal((yield* comments).length, 2);
      yield* page.approve(requestId, after.revision);
      assert.deepEqual(
        (yield* comments).map((c) => c.id),
        [other],
      );
      yield* dashboard("CommentOnLibrary", { id, comment: other, action: "delete" });
      assert.deepEqual(yield* comments, []);
    }),
  ),
);

test(
  "comments and search follow the current project, Trash, restore and deletion",
  liveEffect(() =>
    Effect.gen(function* () {
      const { id, add, comments, editor, owner, grant, project, create, organize, dashboard, sql } =
        yield* setup;

      const elsewhere = randomUUID();
      yield* create(elsewhere);
      const limited = yield* grant(owner, "read", [project]);
      const read = limited.client("LibraryComments", { id });
      const search = limited.client("SearchLibrary", { text: "impeller" });
      const folder = randomUUID();
      yield* organize(
        { _tag: "CreateFolder", id: folder, name: "Drawings", in: { project } },
        { _tag: "Move", id, to: { folder } },
      );
      yield* dashboard("CommentOnLibrary", { id: folder, action: "add", text: "Folder only" });
      assert.match(yield* dashboard("LibraryComments", { id: folder }), [{ version: null }]);
      yield* add("Check the impeller", editor.client);
      assert.match(yield* read, [
        {
          by: { source: null, reportedOrigin: null, clientLabel: null },
          canEdit: false,
          canResolve: false,
        },
      ]);
      assert.match(yield* search, { entries: [{ id }] });

      const hidden = Effect.gen(function* () {
        assert.equal((yield* Effect.flip(read))._tag, "LibraryItemMissing");
        assert.deepEqual((yield* search).entries, []);
        assert.equal(
          (yield* Effect.flip(limited.client("OpenFromLibrary", { id, version: 1 })))._tag,
          "LibraryItemMissing",
        );
      });

      yield* organize({ _tag: "Move", id: folder, to: { project: elsewhere } });
      yield* hidden;
      yield* organize({ _tag: "Move", id: folder, to: { project } });
      assert.equal((yield* read).length, 1);
      yield* organize({ _tag: "Trash", id: folder });
      yield* hidden;
      yield* organize({ _tag: "Restore", id: folder });
      assert.equal((yield* read).length, 1);
      yield* organize({ _tag: "Trash", id });
      yield* dashboard("EraseFromLibrary", { item: id, version: null });
      assert.equal((yield* Effect.flip(comments))._tag, "LibraryItemMissing");
      assert.deepEqual(yield* sql`select text from library_comments`, [{ text: "Folder only" }]);
    }),
  ),
);
