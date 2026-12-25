import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { assert } from "ubqtest";

import { NativeSessionId } from "@fleetfrog/protocol/domain/history";

import { librarySetup } from "../library/testLibrary.ts";
import { hubSessionId } from "./recordingId.ts";
import { common, folder, line, origin } from "./testHistory.ts";

import type { LibrarySave, LibrarySaveReceipt } from "@fleetfrog/protocol/library/libraryItem";
import type { RecordInput, RecordReceipt } from "@fleetfrog/protocol/projects";

import type { Contents } from "../library/testLibrary.ts";

export const title = `Don't use "PLA" for the pump's lid: it warps at 60 °C`;

type SaveReceipt = RecordReceipt | typeof LibrarySaveReceipt.Type;

interface Upload {
  readonly native?: string;
  readonly forkedFrom?: string | null;
  readonly parent?: string | null;
  readonly repository?: string;
}

export const recording = Effect.gen(function* () {
  const hub = yield* librarySetup;
  const { history, machineId, claude, position, project, editor, reader, now } = hub;

  const at = (minutes: number) => DateTime.formatIso(DateTime.add(now, { minutes }));
  const start = line({ ...common, at: at(-60), kind: "session", body: folder });

  const called = (minutes: number, body: string, name = "Bash") =>
    line({ ...common, at: at(minutes), kind: "call", call: `call-${minutes}`, name, body });

  const upload = Effect.fnUntraced(function* (
    pieces: readonly string[],
    {
      native = randomUUID(),
      forkedFrom = null,
      parent = null,
      repository = "orchard",
    }: Upload = {},
  ) {
    const reply = yield* history.append(machineId, {
      ...claude,
      session: native,
      position,
      target: pieces.length,
      pieces,
      origin: {
        ...origin,
        forkedFrom,
        parent,
        repository: { ...origin.repository, path: repository },
      },
    });

    assert.equal(reply._tag, "Position");

    return hubSessionId(claude.tool, { session: NativeSessionId.make(native), subagent: null });
  });

  const shown = (minutes: number, receipt: SaveReceipt) =>
    line({
      ...common,
      at: at(minutes),
      kind: "result",
      call: "one",
      body: JSON.stringify(receipt),
    });

  const saveVersion = Effect.fnUntraced(function* (
    contents: Contents,
    to: LibrarySave["to"] = { _tag: "New", title: "Lid drawing", project: null },
  ) {
    const id = randomUUID();
    const { item } = yield* hub.save(contents, { id, to });

    return { item, save: id, status: "SavingToLibrary" } as const;
  });

  const record = (input: Partial<RecordInput> = {}) =>
    editor.client("Record", {
      projectId: project,
      commandId: randomUUID(),
      kind: "result",
      title,
      ...input,
    });

  const settle = Effect.gen(function* () {
    yield* hub.describer.describeUnread;
    yield* hub.copyFinder.findCopies;
    yield* hub.saveWriters.findWriters;
  });

  const sources = Effect.andThen(settle, reader.client("ReadRecords", { projectId: project })).pipe(
    Effect.map((records) => records.map(({ source }) => source?.session ?? null)),
  );

  return { ...hub, at, start, called, shown, upload, saveVersion, record, settle, sources };
});
