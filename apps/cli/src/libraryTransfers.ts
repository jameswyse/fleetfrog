import { constants, copyFile } from "node:fs/promises";
import path from "node:path";

import { Effect, FileSystem, Option, Predicate, Schedule, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import {
  LocalFileExists,
  LocalFileUnreadable,
  LocalFileUnwritable,
  Unavailable,
  UnreadableReply,
} from "@fleetfrog/client-tools/clientFailure";
import {
  addressUnder,
  LibrarySaveProgress,
  LibraryUploadError,
  type LibraryItem,
} from "@fleetfrog/protocol/library/libraryItem";

import { contentCheck, type LocalFile } from "./localFiles.ts";

export const transfersAtOnce = 4;

const reliably = <A, E extends { readonly _tag: string }, R>(transfer: Effect.Effect<A, E, R>) =>
  transfer.pipe(
    Effect.retry({
      times: 3,
      schedule: Schedule.exponential("500 millis"),
      while: ({ _tag }) => _tag === "Unavailable",
    }),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provide(FetchHttpClient.layer),
  );

const parseJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

const decodeReply = Schema.decodeUnknownEffect(
  Schema.Union([LibrarySaveProgress, LibraryUploadError]),
);

const isProgress = Schema.is(LibrarySaveProgress);

export const uploadFile = Effect.fnUntraced(function* (uploads: string, file: LocalFile) {
  const request = yield* HttpClientRequest.put(addressUnder(uploads, file.path)).pipe(
    HttpClientRequest.bodyFile(file.source),
    Effect.mapError(() => new LocalFileUnreadable({ path: file.source })),
  );

  const response = yield* HttpClient.execute(request).pipe(
    Effect.mapError(() => new Unavailable()),
  );

  const body = yield* response.text.pipe(Effect.mapError(() => new Unavailable()));

  const json = Option.getOrUndefined(parseJson(body));

  const reply = yield* decodeReply(json).pipe(
    Effect.mapError(() =>
      Predicate.hasProperty(json, "_tag") ||
      (response.status >= 200 && response.status < 300 && body.trim())
        ? new UnreadableReply({ change: true })
        : new Unavailable(),
    ),
  );

  return yield* isProgress(reply) ? Effect.succeed(reply) : Effect.fail(reply);
}, reliably);

type SavedFile = LibraryItem["shown"]["files"][number];

export const downloadFile = Effect.fnUntraced(
  function* (request: HttpClientRequest.HttpClientRequest, file: SavedFile, target: string) {
    const fs = yield* FileSystem.FileSystem;
    const folder = path.dirname(target);
    const draft = path.join(folder, `.${crypto.randomUUID()}.fleetfrog`);
    const unwritable = Effect.mapError(() => new LocalFileUnwritable({ path: target }));

    const response = yield* HttpClient.execute(request).pipe(
      Effect.mapError(() => new Unavailable()),
    );

    if (response.status === 404) {
      return "missing" as const;
    }

    if (response.status !== 200) {
      return yield* new Unavailable();
    }

    yield* fs.makeDirectory(folder, { recursive: true }).pipe(unwritable);
    yield* Effect.addFinalizer(() => fs.remove(draft, { force: true }).pipe(Effect.ignore));
    const contents = contentCheck();

    yield* response.stream.pipe(
      Stream.mapError(() => new Unavailable()),
      Stream.tap(contents.add),
      Stream.run(fs.sink(draft)),
      Effect.catchTag("PlatformError", () => new LocalFileUnwritable({ path: target })),
    );

    const received = yield* contents.finish;

    if (received.size !== file.size || received.sha256 !== file.sha256) {
      return yield* new Unavailable();
    }

    yield* Effect.tryPromise({
      try: () => copyFile(draft, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE),
      catch: (cause) =>
        cause instanceof Error && "code" in cause && cause.code === "EEXIST"
          ? new LocalFileExists({ path: target })
          : new LocalFileUnwritable({ path: target }),
    });

    return "downloaded" as const;
  },
  Effect.scoped,
  reliably,
);
