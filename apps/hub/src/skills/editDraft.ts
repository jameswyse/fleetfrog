import { isUtf8 } from "node:buffer";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";
import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { isInstructionFile, largestTextFile } from "@fleetfrog/protocol/skills/skillSet";

import { decodeLabels } from "../activity/auditLog.ts";
import { checkSkillsEditor } from "./skillAccess.ts";
import { buildItem, refuse } from "./skillItem.ts";
import { checkSetSize, draftedItems } from "./skillSets.ts";
import {
  discardDraft,
  dropReplacedContents,
  keepContents,
  lockSkills,
  readContents,
  readDraft,
  readPublished,
  saveDraft,
} from "./skillStorage.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type {
  DraftEdit,
  EditDraft,
  ItemName,
  SkillFile,
  SkillItem,
} from "@fleetfrog/protocol/skills/skillSet";

const editorLabel = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  if (caller._tag === "Owner") {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;

  const [client] =
    yield* sql`select label from project_grants where owner=${caller.owner} and id=${caller.id}`.pipe(
      Effect.flatMap(decodeLabels),
    );

  return client?.label ?? "A connected client";
});

const isShownText = (data: Uint8Array) =>
  data.length <= largestTextFile && !data.includes(0) && isUtf8(data);

const changeFiles = Effect.fnUntraced(function* (
  owner: UserId,
  name: ItemName,
  current: SkillItem | null,
  { write, remove }: Extract<DraftEdit, { _tag: "ChangeFiles" }>,
  textOnly: boolean,
) {
  const files = new Map<string, SkillFile>(current?.files.map((file) => [file.path, file]));

  for (const path of remove) {
    if (!files.delete(path)) {
      return yield* refuse(`${name} has no file at ${path}.`);
    }
  }

  for (const { path, contents, append, executable } of write) {
    const existing = files.get(path);

    const data =
      append && existing
        ? Buffer.concat([yield* readContents(owner, existing.checksum), contents])
        : contents;

    if (textOnly && !isShownText(data)) {
      return yield* refuse(
        `${path} must be text of up to 1 MB. Your person can add other files in the dashboard.`,
      );
    }

    files.set(path, {
      path,
      ...(yield* keepContents(owner, data)),
      executable: executable ?? existing?.executable ?? false,
    });
  }

  return yield* buildItem(
    { name, source: current?.source ?? null, files: [...files.values()] },
    ({ checksum }) => readContents(owner, checksum),
  );
});

export const editDraft = Effect.fn("Skills.editDraft")(function* ({
  name,
  checksum,
  edit,
}: EditDraft) {
  const sql = yield* SqlClient.SqlClient;
  const caller = yield* CurrentCaller;
  const { owner } = caller;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockSkills(owner);
      yield* checkSkillsEditor(caller);

      const published = (yield* readPublished(owner))?.items ?? [];
      const draft = yield* readDraft(owner);
      const original = published.find((item) => item.name === name) ?? null;
      const change = draft.find((each) => each.name === name);
      const current = change ? change.item : original;

      if ((current?.checksum ?? null) !== checksum) {
        return yield* new ActionChanged();
      }

      if (change?.item === null && edit._tag === "ChangeFiles") {
        return yield* refuse(`${name} is removed in the draft. Discard that change first.`);
      }

      if (!current && edit._tag === "RemoveItem") {
        return yield* refuse(
          isInstructionFile(name)
            ? `The set has no ${name}.`
            : `The set has no skill called ${name}.`,
        );
      }

      const next =
        edit._tag === "DiscardChange"
          ? original
          : edit._tag === "RemoveItem"
            ? null
            : yield* changeFiles(owner, name, current, edit, caller._tag !== "Owner");

      if (next?.checksum === original?.checksum) {
        yield* discardDraft(owner, [name]);
      } else {
        const editor = yield* editorLabel(caller);

        const item = {
          name,
          item: next,
          editedBy: next === null ? editor : (editor ?? change?.editedBy ?? null),
        };

        yield* checkSetSize(
          draftedItems(published, [...draft.filter((each) => each.name !== name), item]),
        );
        yield* saveDraft(owner, item);
      }

      yield* dropReplacedContents(owner, change?.item ?? null);

      return { checksum: next?.checksum ?? null };
    }),
  );
});
