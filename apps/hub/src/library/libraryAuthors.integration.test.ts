import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, line } from "../history/testHistory.ts";
import { recording } from "../history/testSaves.ts";
import { describe } from "./testLibrary.ts";

const author = { app: "ChatGPT", model: "claimed" };
const note = "Check the hose connection on the pump";

const setup = Effect.gen(function* () {
  const hub = yield* recording;
  const { editor, project, request, dashboard, at } = hub;
  const save = randomUUID();
  const text = "Use a small clamp.";
  const [file] = describe({ "pump.md": text });

  const progress = yield* editor.client("SaveToLibrary", {
    save,
    into: { project },
    files: [file],
    note,
    ...author,
  });

  assert(progress._tag === "Uploading");
  const uploaded = yield* request(progress.address + "/pump.md", { method: "PUT", body: text });
  assert(uploaded.ok);
  const { entries } = yield* dashboard("SearchLibrary", {});
  const [entry] = entries;
  assert(entry);
  const { id } = entry;

  const added = yield* editor.client("CommentOnLibrary", {
    id,
    action: "add",
    text: "Which size?",
    ...author,
  });

  assert("comment" in added);

  const read = dashboard("OpenFromLibrary", { id }).pipe(
    Effect.map(({ entry: opened }) => opened.contents?.saved.by),
  );

  const comments = dashboard("LibraryComments", { id });
  const makers = dashboard("LibraryAuthors", {});

  const result = (call: string, receipt: unknown) =>
    line({
      ...common,
      kind: "result",
      at: at(0),
      call,
      body: JSON.stringify({ content: [{ text: JSON.stringify(receipt) }] }),
    });

  const call = (tool: string, body: string) =>
    line({
      ...common,
      kind: "call",
      at: at(-1),
      call: tool,
      name: "mcp__executor__execute",
      body: `return tools.library_${tool}(${body})`,
    });

  const saved = result("save", { status: "SavedToLibrary", save });
  const commented = result("comment", added);

  return { ...hub, id, change: save, read, comments, makers, call, saved, commented };
});

test(
  "only the session that made the call confirms its model, and purging it removes the link",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        call,
        change,
        read,
        comments,
        makers,
        saved,
        commented,
        upload,
        at,
        start,
        settle,
        dashboard,
        rpc,
        owner,
        id,
        editor,
        project,
        grant,
      } = yield* setup;

      const claimed = { kind: "agent", ...author, confirmed: false } as const;
      assert.deepEqual(yield* makers, [claimed]);
      assert.match(yield* read, { client: editor.id, source: null, reportedOrigin: author });
      assert.match(yield* comments, [{ by: { source: null, reportedOrigin: author } }]);
      yield* upload([
        start,
        line({ ...common, kind: "assistant", body: "Here are the receipts", model: "copied" }),
        saved,
        commented,
      ]);
      yield* settle;
      assert.match(yield* read, { source: null });
      assert.match(yield* comments, [{ by: { source: null } }]);

      const model = (name: string) =>
        line({ ...common, at: at(-1), model: name, kind: "assistant", body: "Writing" });

      const session = yield* upload([
        start,
        model("one"),
        call("save", JSON.stringify({ save: change, note })),
        saved,
        call("comment", JSON.stringify({ id, text: "Which size?" })),
        commented,
        model("two"),
      ]);

      yield* settle;
      const source = { session, tool: "claude-code", model: "one" } as const;
      assert.match(yield* read, { source });
      assert.match(yield* comments, [{ by: { source: { ...source, model: "two" } } }]);

      const confirmed = {
        kind: "agent",
        app: "claude-code",
        model: "one",
        confirmed: true,
      } as const;

      assert.deepEqual(yield* makers, [confirmed]);
      assert.match(yield* dashboard("SearchLibrary", { authors: [confirmed] }), {
        entries: [{ id }],
      });
      assert.deepEqual((yield* dashboard("SearchLibrary", { authors: [claimed] })).entries, []);
      const limited = yield* grant(owner, "read", [project]);
      assert.deepEqual(yield* limited.client("LibraryAuthors", {}), []);
      assert.deepEqual(
        (yield* limited.client("SearchLibrary", { authors: [confirmed] })).entries,
        [],
      );
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match(yield* read, { source: null, reportedOrigin: author });
      assert.match(yield* comments, [{ by: { source: null, reportedOrigin: author } }]);
      assert.deepEqual(yield* makers, [claimed]);
    }),
  ),
);

test(
  "the client sign-in label is available when neither a session nor a report identifies the app",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, editor, dashboard, sql } = yield* recording;
      yield* sql`update project_grants set label='Executor' where id=${editor.id}`;
      const { item: id } = yield* save({ "report.md": "first" });
      yield* editor.client("CommentOnLibrary", { id, action: "add", text: "Check that" });
      const by = { clientLabel: "Executor", source: null, reportedOrigin: null };
      assert.match(yield* dashboard("OpenFromLibrary", { id }), {
        entry: { contents: { saved: { by } } },
      });
      assert.match(yield* dashboard("LibraryComments", { id }), [{ by }]);
      assert.deepEqual(yield* dashboard("LibraryAuthors", {}), [
        { kind: "client", label: "Executor" },
      ]);
      yield* editor.client("CommentOnLibrary", {
        id,
        action: "add",
        text: "Which one?",
        model: "heron",
      });
      yield* sql`delete from project_grants where id=${editor.id}`;
      assert.deepEqual(yield* dashboard("LibraryAuthors", {}), [
        { kind: "client", label: "Executor" },
      ]);
      assert.match(yield* dashboard("LibraryComments", { id }), [
        { by },
        { by: { source: null, reportedOrigin: { app: "Executor", model: "heron" } } },
      ]);
    }),
  ),
);

for (const field of ["note", "save"] as const) {
  test(
    `an Executor call that hides the receipt links a save by its ${field}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { call, change, read, start, upload, settle } = yield* setup;

        const session = yield* upload([
          start,
          call("save", JSON.stringify(field === "save" ? { save: change } : { note })),
        ]);

        yield* settle;
        assert.match(yield* read, { source: { session } });
      }),
    ),
  );
}

test(
  "receipts read from files cannot confirm a legacy save, a batch save or a comment",
  liveEffect(() =>
    Effect.gen(function* () {
      const { id, change, read, comments, saved, commented, start, upload, settle, sql } =
        yield* setup;

      yield* sql`update library_changes set item_id=${id} where id=${change}`;

      const readLog = (call: string) =>
        line({ ...common, kind: "call", call, name: "Bash", body: "cat library-" + call + ".log" });

      yield* upload([start, readLog("save"), saved, readLog("comment"), commented]);
      yield* settle;
      assert.match(yield* read, { source: null });
      assert.match(yield* comments, [{ by: { source: null } }]);
      yield* upload([
        start,
        readLog("legacy"),
        line({
          ...common,
          kind: "result",
          call: "legacy",
          body: JSON.stringify({ status: "SavedToLibrary", save: change, item: id }),
        }),
      ]);
      yield* settle;
      assert.match(yield* read, { source: null });
    }),
  ),
);

test(
  "a hidden receipt names one save even if two agents give the same note",
  liveEffect(() =>
    Effect.gen(function* () {
      const { change, call, read, start, upload, settle } = yield* setup;
      yield* upload([start, call("save", JSON.stringify({ save: randomUUID(), note }))]);
      yield* settle;
      assert.match(yield* read, { source: null });
      const session = yield* upload([start, call("save", JSON.stringify({ save: change, note }))]);
      yield* settle;
      assert.match(yield* read, { source: { session } });
    }),
  ),
);

test(
  "the app and model on the call take precedence over other nearby activity",
  liveEffect(() =>
    Effect.gen(function* () {
      const { read, saved, start, upload, settle } = yield* setup;

      const session = yield* upload([
        start,
        line({
          ...common,
          kind: "call",
          name: "library-save",
          body: "{}",
          call: "save",
          model: "heron",
        }),
        line({ ...common, kind: "assistant", body: "Checking", model: "other" }),
        saved,
      ]);

      yield* settle;
      assert.match(yield* read, { source: { session, model: "heron" } });
    }),
  ),
);

test(
  "Executor can hide the comment receipt if the call names the item and the comment",
  liveEffect(() =>
    Effect.gen(function* () {
      const { id, comments, call, start, upload, settle, editor } = yield* setup;
      const text = "The longest bolts are missing";
      yield* editor.client("CommentOnLibrary", { id, action: "add", text });
      const session = yield* upload([start, call("comment", JSON.stringify({ id, text }))]);
      yield* settle;
      assert.match(yield* comments, [{ by: { source: null } }, { by: { source: { session } } }]);
    }),
  ),
);

for (const format of ["operation", "path", "command"] as const) {
  test(
    "Executor receipts identify the app and model when the tool is named by " + format,
    liveEffect(() =>
      Effect.gen(function* () {
        const { read, comments, start, upload, saved, commented, settle } = yield* setup;

        const invoke = (name: string) => {
          const tool = "library-" + name;

          const [runner, input] =
            format === "command"
              ? (["Bash", { command: "executor call fleetfrog." + tool + " '{}'" }] as const)
              : format === "path"
                ? ([
                    "mcp__executor__call",
                    { calls: { path: "tools.fleetfrog." + tool, args: {} } },
                  ] as const)
                : (["mcp__executor__fleetfrog", { operation: tool, input: {} }] as const);

          return line({
            ...common,
            kind: "call",
            call: name,
            name: runner,
            model: "heron",
            body: JSON.stringify(input),
          });
        };

        const session = yield* upload([start, invoke("save"), saved, invoke("comment"), commented]);
        yield* settle;
        const source = { session, model: "heron" };
        assert.match(yield* read, { source });
        assert.match(yield* comments, [{ by: { source } }]);
      }),
    ),
  );
}
