import { Effect, Queue, Schema, Stream } from "effect";
import { Command, UiSchema, type Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { LibrarySave } from "@fleetfrog/protocol/library/libraryItem";

import { CountItems, ListItems, ReadItem, ReadNeighbours } from "../libraryQueries.ts";
import { FileUpload } from "./FileUpload.ts";
import {
  cancelSave,
  describeRefusal,
  mayPass,
  reconnecting,
  startSave,
  type SaveRefusal,
} from "./startSave.ts";

const { save: Id } = LibrarySave.fields;

export const Upload = UiSchema.TaggedEnum({
  Progressed: { sent: Schema.Int },
  Interrupted: {},
  Finished: { item: Id },
  Refused: { message: Schema.String },
});
type Upload = typeof Upload.Type;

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

      return ({ owner, save, to, files }) =>
        Stream.callback<Upload, never, Query.Cache>((queue) => {
          const [first, ...others] = files;
          const declare = ({ name, size }: File) => ({ path: name, size });

          const input: LibrarySave = {
            save,
            to,
            files: [declare(first), ...others.map(declare)],
          };

          const start = startSave(api, owner, input);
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
