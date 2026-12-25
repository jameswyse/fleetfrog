import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, line } from "../testHistory.ts";
import { recording } from "../testSaves.ts";

test(
  "a handover gives the goal, where the session stopped, its successful edits, its saves and where the work is",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* recording;
      const { at, start, called, shown, upload, record, history, claude, machineId, reader } = hub;
      const decision = yield* record({ kind: "decision", title: "Print the lid in PETG" });
      const native = randomUUID();

      const said = (kind: "user" | "assistant", minutes: number, body: string) =>
        line({ ...common, at: at(minutes), kind, body });

      const pieces = [
        start,
        said("user", -9, "Redraw the pump's lid"),
        called(-8, JSON.stringify({ file_path: "/private-path/backend/lid.scad" }), "Edit"),
        shown(-7, decision),
        said("user", -6, "Leave the hinge alone"),
        called(-5, JSON.stringify({ file_path: "/private-path/backend/lid.scad" }), "Edit"),
        called(-4, JSON.stringify({ file_path: "/private-path/backend/hinge.scad" }), "Edit"),
        said("assistant", -3, "The lid is redrawn. Should the rim be 2 mm or 3 mm?"),
        called(-2, JSON.stringify({ command: "make lid.stl" })),
      ];

      const session = yield* upload(pieces, { native });

      const { client } = reader;
      const key = { ...claude, session: native };
      const held = yield* history.position(machineId, key);
      assert.equal(held._tag, "Position");

      if (held._tag !== "Position") {
        return;
      }

      const edit = (minutes: number, path: string, outcome: "ok" | "failed") => ({
        kind: "tool" as const,
        key: `call-${minutes}`,
        outcome,
        files: [{ path, added: 1, removed: 0 }] as const,
      });

      yield* history.activity(machineId, {
        ...key,
        transcript: held.position,
        rows: [
          edit(-8, "/private-path/backend/lid.scad", "ok"),
          edit(-5, "/private-path/backend/lid.scad", "ok"),
          edit(-4, "/private-path/backend/hinge.scad", "failed"),
          { kind: "tool", key: "call--2", event: 8, outcome: "failed", exitCode: 2 },
        ],
      });

      yield* hub.settle;

      assert.match(yield* client("Handover", { session }), {
        promptCount: 2,
        prompts: [
          { ordinal: 1, text: "Redraw the pump's lid" },
          { ordinal: 4, text: "Leave the hinge alone" },
        ],
        lastReply: { ordinal: 7, text: "The lid is redrawn. Should the rim be 2 mm or 3 mm?" },
        editedCount: 1,
        edited: [{ path: "/private-path/backend/lid.scad", edits: 2, ordinals: [5, 2] }],
        saves: [{ kind: "decision", title: "Print the lid in PETG" }],
        workspace: { path: "/private-path/backend", state: null },
      });

      const { lastCalls } = yield* client("Handover", { session });

      assert.match(lastCalls.at(-1), {
        ordinal: 8,
        summary: "make lid.stl",
        failure: { outcome: "failed", exitCode: 2 },
      });
    }),
  ),
);

test(
  "someone who can't open the session can't get its handover",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* recording;
      const session = yield* hub.upload([hub.start]);
      const elsewhere = randomUUID();
      yield* hub.create(elsewhere, hub.editor.client, "remote:example.test/meadow");
      const other = yield* hub.grant(hub.owner, "read", [elsewhere]);
      yield* hub.setSessionAccess(hub.owner, other.id, true);

      const refused = yield* other.client("Handover", { session }).pipe(Effect.flip);

      assert.equal(refused._tag, "Denied");
    }),
  ),
);
