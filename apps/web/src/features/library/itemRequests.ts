import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";
import { copyText } from "#/ui/copyText.ts";
import { notice } from "#/ui/notice.ts";

import { ArchiveChange, ArchiveOutcome, ChangeArchive } from "./archive/ChangeArchive.ts";
import { EditItem, EditOutcome } from "./folders/EditItem.ts";
import { ChangeOutcome } from "./trash/ChangeItem.ts";
import { moveToTrash } from "./trash/ConfirmTrash.ts";

import type { LibraryEdit } from "@fleetfrog/protocol/library/libraryItem";

import type { ItemRequest } from "./itemMenu.ts";

export const ItemResult = Schema.Struct({
  done: Schema.String,
  problem: Schema.NullOr(Schema.String),
});
export type ItemResult = typeof ItemResult.Type;

const itemNotice = notice("library-item");

export const clearedResult = itemNotice.cleared;

export const announceResult = ({ done, problem }: ItemResult) =>
  problem === null ? itemNotice.confirmed(done) : itemNotice.failed(problem);

const copyItemLink = Command.make(
  "Library/copyItemLink",
  { args: { href: Schema.String } },
  Effect.fnUntraced(function* ({ href }): Effect.fn.Return<ItemResult> {
    const address = new URL(href, globalThis.location.origin).href;
    const copied = yield* copyText(address);

    return {
      done: "Copied link",
      problem: copied ? null : `Couldn't copy. The link is ${address}`,
    };
  }),
);

export function trashResult(title: string, outcome: typeof ChangeOutcome.Type): ItemResult {
  return {
    done: `Moved ${title} to the trash`,
    problem: ChangeOutcome.match(outcome, {
      Changed: () => null,
      Refused: ({ message }) => message,
    }),
  };
}

export const editItem = (owner: string, edit: typeof LibraryEdit.Type, done: string) =>
  Command.map(EditItem.make({ owner, edit }), (outcome): ItemResult => ({
    done,
    problem: EditOutcome.match(outcome, {
      Changed: () => null,
      Refused: ({ message }) => message,
    }),
  }));

const restoreItem = (owner: string, item: string, done: string) =>
  Command.map(
    ChangeArchive.make({ owner, change: ArchiveChange.Restore({ item }) }),
    (outcome): ItemResult => ({
      done,
      problem: ArchiveOutcome.match(outcome, {
        Changed: () => null,
        Refused: ({ message }) => message,
      }),
    }),
  );

export function answerRequest(
  owner: string,
  { action, item: { item, title, results } }: ItemRequest,
) {
  switch (action) {
    case "CopyLink":
      return copyItemLink.make({ href: AppRoute.LibraryItem.href({ params: { item } }) });

    case "Pin":
      return editItem(owner, { item, pinned: true }, `Pinned ${title}`);

    case "Unpin":
      return editItem(owner, { item, pinned: false }, `Unpinned ${title}`);

    case "Restore":
      return restoreItem(owner, item, `Restored ${title}`);

    case "Trash":
      return results.length > 0
        ? null
        : Command.map(moveToTrash(owner, { item, version: null }), (outcome) =>
            trashResult(title, outcome),
          );

    case "Move":
    case "Archive":
      return null;

    default: {
      const _exhaustive: never = action;

      return _exhaustive;
    }
  }
}
