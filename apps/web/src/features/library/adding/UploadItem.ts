import { Effect, Queue, Schedule, Schema, Stream } from "effect";
import { Command, UiSchema, type Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import {
  LibrarySave,
  type LibraryChecksumNeeded,
  type LibraryFileTooLarge,
  type LibraryUploadError,
} from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure, unavailableReasons } from "../libraryFailure.ts";
import { CountItems, ListItems, ReadItem, ReadNeighbours } from "../libraryQueries.ts";
import { FileUpload, type FileUnreadable, type UploadInterrupted } from "./FileUpload.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

const { save: Id } = LibrarySave.fields;

type Refusal =
  | ClientError
  | FileUnreadable
  | LibraryChecksumNeeded
  | LibraryFileTooLarge
  | LibraryUploadError
  | UploadInterrupted;

export const Upload = UiSchema.TaggedEnum({
  Progressed: { sent: Schema.Int },
  Interrupted: {},
  Finished: { item: Id },
  Refused: { message: Schema.String },
});
type Upload = typeof Upload.Type;

const reconnecting = Schedule.exponential("1 second").pipe(Schedule.upTo({ times: 6 }));

const passing: ReadonlySet<Refusal["_tag"]> = new Set([
  "ConnectionFailed",
  "StorageUnavailable",
  "UploadInterrupted",
]);

const mayPass = ({ _tag }: Refusal) => passing.has(_tag);

function describeRefusal(refusal: Refusal) {
  if (refusal._tag === "LibraryFileTooLarge") {
    return `${refusal.path} is ${formatBytes(refusal.size)}. The maximum upload size is ${formatBytes(refusal.limit)}.`;
  }

  if (refusal._tag === "LibraryFull") {
    return "The Library’s storage is nearly full. Free some space, then try again.";
  }

  if (refusal._tag === "LibraryUnavailable") {
    return `${unavailableReasons[refusal.reason]} to save files.`;
  }

  if (refusal._tag === "FileUnreadable") {
    return `Couldn’t read ${refusal.path}. Remove it, then choose it again. If it’s a folder, choose the files inside it instead.`;
  }

  if (refusal._tag === "LibraryUploadDamaged") {
    return `${refusal.path} changed while it uploaded. Remove it, choose it again, then try again.`;
  }

  if (refusal._tag === "ProjectsUnavailable") {
    return "Projects aren’t available right now. Try again soon, or choose No project.";
  }

  if (refusal._tag === "LibraryVersionOutOfDate") {
    return `The latest version is now version ${refusal.latest}. Close this and check it before you add yours.`;
  }

  if (refusal._tag === "LibraryItemMissing") {
    return refusal.archived
      ? "This item has been archived. Restore it, then try again."
      : "This item has been deleted. If it’s in the trash, restore it, then try again.";
  }

  return refusal._tag === "LibraryUploadClosed"
    ? "The upload timed out. Try again."
    : describeFailure(refusal, "save this item");
}

const refreshed = Effect.all([
  ListItems.invalidate(),
  CountItems.invalidate(),
  ReadItem.invalidate(),
  ReadNeighbours.invalidate(),
]);

export class UploadItem extends Command.Service<UploadItem>()("Library/upload", {
  args: {
    owner: Schema.String,
    save: Id,
    to: LibrarySave.fields.to,
    files: Schema.NonEmptyArray(Schema.File),
  },
  success: Upload,
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OwnerClient;
      const upload = yield* FileUpload;

      const cancel = (owner: string, save: string) =>
        api
          .write(owner, ({ request }) => request((client) => client("CancelLibrarySave", { save })))
          .pipe(Effect.ignore({ log: "Debug" }));

      return ({ owner, save, to, files }) =>
        Stream.callback<Upload, never, Query.Cache>((queue) => {
          const [first, ...others] = files;
          const declare = ({ name, size }: File) => ({ path: name, size });

          const input: LibrarySave = {
            save,
            to,
            files: [declare(first), ...others.map(declare)],
          };

          const start = Effect.gen(function* () {
            const answer = yield* api.request(owner, (client) =>
              client("StartLibrarySave", input).pipe(
                Effect.catchTags({
                  LibraryChecksumNeeded: (refusal) => Effect.succeed(refusal),
                  LibraryFileTooLarge: (refusal) => Effect.succeed(refusal),
                  LibraryFull: (refusal) => Effect.succeed(refusal),
                  LibraryUnavailable: (refusal) => Effect.succeed(refusal),
                  LibraryVersionOutOfDate: (refusal) => Effect.succeed(refusal),
                }),
              ),
            );

            return answer._tag === "Uploading" || answer._tag === "Saved" ? answer : yield* answer;
          });

          const sent = new Map(files.map(({ name, size }) => [name, size]));

          const report = () =>
            Queue.offerUnsafe(
              queue,
              Upload.Progressed({
                sent: [...sent.values()].reduce((sum, bytes) => sum + bytes, 0),
              }),
            );

          const transfer = Effect.gen(function* () {
            const started = yield* start;

            if (started._tag === "Saved") {
              return started.item;
            }

            const waiting = files.filter(({ name }) => started.waiting.includes(name));
            waiting.forEach(({ name }) => sent.set(name, 0));
            report();

            yield* Effect.forEach(
              waiting,
              (file) =>
                upload.send({
                  address: `${started.address}/${encodeURIComponent(file.name)}`,
                  file,
                  onProgress: (bytes) => {
                    sent.set(file.name, Math.min(bytes, file.size));
                    report();
                  },
                }),
              { concurrency: 3, discard: true },
            ).pipe(
              Effect.catchTag("LibraryUploadClosed", (closed) =>
                Effect.filterOrFail(
                  start,
                  ({ _tag }) => _tag === "Saved",
                  () => closed,
                ),
              ),
            );

            return started.item;
          });

          return transfer.pipe(
            Effect.tapError((refusal) =>
              mayPass(refusal) ? Queue.offer(queue, Upload.Interrupted()) : Effect.void,
            ),
            Effect.retry({ schedule: reconnecting, while: mayPass }),
            Effect.ensuring(refreshed),
            Effect.onInterrupt(() => cancel(owner, save)),
            Effect.map((item) => Upload.Finished({ item })),
            Effect.catch((refusal: Refusal) =>
              cancel(owner, save).pipe(
                Effect.as(Upload.Refused({ message: describeRefusal(refusal) })),
              ),
            ),
            Effect.flatMap((outcome) => Queue.offer(queue, outcome)),
            Effect.andThen(Queue.end(queue)),
          );
        });
    }),
  );
}
