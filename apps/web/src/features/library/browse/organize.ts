import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { LibraryRefusal, OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";

import { describeFailure, refusal } from "../libraryFailure.ts";
import { invalidateItems } from "../libraryQueries.ts";
import { Entry } from "./entry.ts";
import { FolderPage, OpenEntry, Recent, Found, Folders } from "./treeQueries.ts";

export const Change = UiSchema.TaggedEnum({
  Apply: { steps: Schema.NonEmptyArray(OrganizeStep), moving: Schema.optionalKey(Entry) },
  Undo: { undo: Schema.String },
});

export const Confirmation = Schema.Struct({
  action: Change,
  readers: Schema.Array(Schema.String),
  message: Schema.String,
});

export const RestoreTarget = Schema.Struct({
  _tag: Schema.Literals(["Restore", "Unarchive"]),
  id: Schema.String,
});

export const Outcome = UiSchema.TaggedEnum({
  Confirm: Confirmation.fields,
  Changed: { change: Schema.String },
  Failed: {
    problem: Schema.String,
    retryable: Schema.optionalKey(Schema.Boolean),
    back: Schema.optionalKey(LibraryRefusal.cases.InAnotherProject),
    restore: Schema.optionalKey(RestoreTarget),
  },
});

const patchEntry = (entry: Entry, steps: readonly OrganizeStep[]) => {
  const changed = { ...entry };

  for (const step of steps) {
    if (step.id !== entry.id) {
      continue;
    }

    if (step._tag === "Pin") {
      changed.pinned = step.pinned;
    }

    if (step._tag === "Rename") {
      changed.name = step.name;
    }

    if (step._tag === "Describe") {
      changed.description = step.description;
    }

    if (step._tag === "Move") {
      changed.parent = step.to && "folder" in step.to ? step.to.folder : null;
    }
  }

  return changed;
};

export class Organize extends Command.Service<Organize>()("Library/organize", {
  args: {
    owner: Schema.String,
    action: Change,
    previewOnly: Schema.optionalKey(Schema.Boolean),
    accepted: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  success: Outcome,
  optimistic: ({ owner, action, previewOnly }) => {
    if (previewOnly || action._tag !== "Apply") {
      return [];
    }

    const { steps, moving } = action;
    const move = steps.find((s) => s._tag === "Move");
    const update = (entry: Entry) => patchEntry(entry, steps);

    return [
      OpenEntry.patchAll((page, args) =>
        owner === args.owner ? { ...page, entry: update(page.entry) } : page,
      ),
      Recent.patchAll((rows, args) =>
        owner === args.owner
          ? rows.map((row) => {
              const [first, ...rest] = row.entries;

              return { ...row, entries: [update(first), ...rest.map(update)] };
            })
          : rows,
      ),
      Found.patchAll((page, args) =>
        owner === args.owner
          ? {
              ...page,
              entries: page.entries
                .map(update)
                .filter((entry) => !args.filter.pinned || entry.pinned),
            }
          : page,
      ),
      FolderPage.patchAll((page, args) => {
        if (owner !== args.owner || args.archived) {
          return page;
        }

        const entries = page.entries.filter((entry) => entry.id !== move?.id).map(update);

        if (move && moving && !args.after) {
          const to = move.to;

          if (
            to === null
              ? !args.in
              : "folder" in to
                ? to.folder === page.folder?.id
                : args.in && "project" in args.in && args.in.project === to.project
          ) {
            entries.unshift(update(moving));
          }
        }

        return { ...page, entries };
      }),
      Folders.patchAll((folders, args) =>
        owner !== args.owner
          ? folders
          : folders.map((folder) => {
              const step = steps.find((s) => s.id === folder.id && s._tag === "Pin");

              return step?._tag === "Pin" ? { ...folder, pinned: step.pinned } : folder;
            }),
      ),
    ];
  },
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) => ({ owner, action, previewOnly, accepted = [] }) => {
      const undo = action._tag === "Undo";

      const requestChange = (preview: boolean) => {
        const change = SecureRandom.uuidV4Unsafe();

        return api.write(owner, ({ request }) =>
          request((client) =>
            (action._tag === "Apply"
              ? client("OrganizeLibrary", { change, preview, agreed: true, steps: action.steps })
              : client("UndoInLibrary", { change, preview, undo: action.undo })
            ).pipe(
              Effect.catchTag("LibraryRefused", ({ reason }) => {
                const step = action._tag === "Apply" ? action.steps[0] : null;

                const restore =
                  reason._tag === "FolderGone" &&
                  (step?._tag === "Restore" || step?._tag === "Unarchive")
                    ? { _tag: step._tag, id: step.id }
                    : null;

                return Effect.succeed(
                  Outcome.Failed({
                    problem: refusal(reason),
                    ...(reason._tag === "InAnotherProject" && { back: reason }),
                    ...(restore && { restore }),
                  }),
                );
              }),
            ),
          ),
        );
      };

      return Effect.gen(function* () {
        if (
          previewOnly ||
          action._tag === "Undo" ||
          action.steps.some(
            (step) =>
              step._tag === "Move" ||
              (step._tag === "Restore" && step.version !== undefined) ||
              ((step._tag === "Restore" || step._tag === "Unarchive") && step.to),
          )
        ) {
          const preview = yield* requestChange(true);

          if ("_tag" in preview) {
            return preview;
          }

          const readers = new Map(
            preview.results
              .flatMap((result) => result.newReaders ?? [])
              .map((reader) => [reader.client, reader.label ?? "Unnamed client"]),
          );

          if (previewOnly || [...readers.keys()].some((client) => !accepted.includes(client))) {
            return Outcome.Confirm({
              action,
              readers: [...readers.keys()],
              message: readers.size ? [...readers.values()].join(", ") + " will gain access." : "",
            });
          }
        }

        const answer = yield* requestChange(false);

        return "_tag" in answer ? answer : Outcome.Changed({ change: answer.change });
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed(
            Outcome.Failed({
              retryable: undo,
              problem:
                undo && previewOnly
                  ? "Moved. " + describeFailure(error, "check whether you can undo the move")
                  : describeFailure(error, undo ? "undo the move" : "change the Library"),
            }),
          ),
        ),
        Effect.tap((result) => (result._tag === "Changed" ? invalidateItems : Effect.void)),
      );
    }),
  );
}
