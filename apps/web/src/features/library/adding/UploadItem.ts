import { Clock, Effect, Predicate, Queue, Schedule, Schema, Stream } from "effect";
import { Command, UiSchema, type Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import {
  addressUnder,
  LibrarySave,
  LibraryUploadClosed,
} from "@fleetfrog/protocol/library/libraryItem";

import { Destination } from "../browse/location.ts";
import { invalidateItems } from "../libraryQueries.ts";
import { ChosenFile } from "./chosenFiles.ts";
import { FileUpload } from "./FileUpload.ts";
import {
  startUpload,
  cancelSave,
  describeRefusal,
  mayPass,
  reconnecting,
  startSave,
  type SaveRefusal,
} from "./startSave.ts";

import type { SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";

const { save: Id } = LibrarySave.fields;

export const Upload = UiSchema.TaggedEnum({
  Progressed: { sent: Schema.Int },
  Interrupted: {},
  Finished: { item: Id },
  Refused: { message: Schema.String },
});
type Upload = typeof Upload.Type;

export class UploadItem extends Command.Service<UploadItem>()("Library/upload", {
  args: {
    owner: Schema.String,
    save: Id,
    to: Schema.Union([
      LibrarySave.fields.to,
      Schema.TaggedStruct("Upload", {
        place: Destination,
        title: Schema.String,
        together: Schema.Boolean,
        opensTo: Schema.NullOr(Schema.String),
      }),
    ]),
    files: Schema.NonEmptyArray(ChosenFile),
  },
  success: Upload,
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OwnerClient;
      const upload = yield* FileUpload;

      return ({ owner, save, to, files }) =>
        Stream.callback<Upload, never, Query.Cache>((queue) => {
          const [first, ...others] = files;
          const declare = ({ path, file }: ChosenFile) => ({ path, size: file.size });

          const parts: SaveToLibrary["files"] = [declare(first), ...others.map(declare)];

          const start = Effect.gen(function* () {
            if (to._tag !== "Upload") {
              return yield* startSave(api, owner, { save, to, files: parts });
            }

            return yield* startUpload(api, owner, {
              save,
              files: parts,
              agreed: true,
              ...(to.together
                ? {
                    into: { create: { name: to.title, in: to.place } },
                    keepTogether: true,
                    opensTo: to.opensTo,
                  }
                : to.place
                  ? { into: to.place }
                  : { into: { create: { name: "Unsorted", in: null } }, keepTogether: false }),
            });
          });

          const sent = new Map(files.map(({ path, file }) => [path, file.size]));

          const reports = Effect.suspend(() =>
            Queue.offer(
              queue,
              Upload.Progressed({
                sent: [...sent.values()].reduce((sum, bytes) => sum + bytes, 0),
              }),
            ),
          ).pipe(Effect.repeat(Schedule.spaced("200 millis")));

          let expiresAt = Number.POSITIVE_INFINITY;

          const transfer = Effect.gen(function* () {
            if ((yield* Clock.currentTimeMillis) >= expiresAt) {
              return yield* new LibraryUploadClosed();
            }

            const started = yield* start;

            if (started._tag === "Saved") {
              return started.item;
            }

            expiresAt = Date.parse(started.expiresAt);
            const waiting = files.filter(({ path }) => started.waiting.includes(path));
            waiting.forEach(({ path }) => sent.set(path, 0));

            yield* Effect.forEach(
              waiting,
              ({ path, file }) =>
                upload.send({
                  address: addressUnder(started.address, path),
                  path,
                  file,
                  onProgress: (bytes) => {
                    sent.set(path, Math.min(bytes, file.size));
                  },
                }),
              { concurrency: 3, discard: true },
            ).pipe(
              Effect.raceFirst(reports),
              Effect.catchTag("LibraryUploadClosed", (closed) =>
                Effect.filterOrFail(
                  start,
                  ({ _tag }) => _tag === "Saved",
                  () => closed,
                ),
              ),
            );

            if ("item" in started && Predicate.isString(started.item)) {
              return started.item;
            }

            const finished = yield* start;

            if (finished._tag !== "Saved") {
              return yield* new LibraryUploadClosed();
            }

            return finished.item;
          });

          return transfer.pipe(
            Effect.tapError((refusal) =>
              mayPass(refusal) ? Queue.offer(queue, Upload.Interrupted()) : Effect.void,
            ),
            Effect.retry({
              schedule: Schedule.min([reconnecting, Schedule.spaced("30 seconds")]),
              while: mayPass,
            }),
            Effect.ensuring(invalidateItems),
            Effect.onInterrupt(() => cancelSave(api, owner, save)),
            Effect.map((item) => Upload.Finished({ item })),
            Effect.catch((refusal: SaveRefusal) =>
              cancelSave(api, owner, save).pipe(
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
