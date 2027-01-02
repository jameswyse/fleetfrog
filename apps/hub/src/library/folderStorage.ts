import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { Clock, Deferred, Duration, Effect, Layer, Stream } from "effect";

import {
  LibraryFull,
  LibraryUnavailable,
  LibraryUploadDamaged,
} from "@fleetfrog/protocol/library/libraryItem";

import { HubConfig } from "../hubConfig.ts";
import { boundedFileCalls, FileMissing, type FileCallError } from "./boundedFileCalls.ts";
import {
  LibraryStorage,
  type ExpectedContent,
  type StoredContent,
  type StoredFile,
  type VersionFolder,
} from "./libraryStorage.ts";

export const itemsFolder = "items";
export const markerFile = ".fleetfrog-library";

const chunkSize = 256 * 1024;
const slowDisk = "10 minutes";
const abandonedAfter = Duration.days(1);

const outOfSpace = new Set(["ENOSPC", "EDQUOT"]);

const reasonFor = (error: FileCallError) =>
  new LibraryUnavailable({
    reason: error._tag === "FileCallStalled" ? "NotResponding" : "Unreadable",
  });

const unavailable = Effect.mapError(reasonFor);

const unwritable = Effect.mapError((error: FileCallError) =>
  error._tag === "FileCallFailed" && error.code !== null && outOfSpace.has(error.code)
    ? new LibraryFull()
    : reasonFor(error),
);

export const folderStorage = Layer.effect(LibraryStorage)(
  Effect.gen(function* () {
    const { libraryDirectory } = yield* HubConfig;
    const { attempt, finish } = yield* boundedFileCalls;

    const root = path.resolve(libraryDirectory);
    const incoming = path.join(root, "incoming");
    const items = path.join(root, itemsFolder);
    const marker = path.join(root, markerFile);

    const itemFolder = ({ item }: VersionFolder) => path.join(items, item);

    const outside = (stored: VersionFolder | StoredFile) =>
      Effect.logWarning("A Library file's location leads outside its folder.").pipe(
        Effect.annotateLogs({
          item: stored.item,
          folder: stored.folder,
          path: "path" in stored ? stored.path : null,
        }),
        Effect.andThen(Effect.fail(new FileMissing())),
      );

    const folderOf = Effect.fnUntraced(function* (version: VersionFolder) {
      const item = itemFolder(version);
      const folder = path.join(item, version.folder);

      if (path.basename(item) !== version.item || path.basename(folder) !== version.folder) {
        return yield* outside(version);
      }

      return folder;
    });

    const locate = Effect.fnUntraced(function* (file: StoredFile) {
      const folder = yield* folderOf(file);
      const names = file.path.split("/");
      const target = path.join(folder, ...names);

      if (target !== [folder, ...names].join(path.sep)) {
        return yield* outside(file);
      }

      return target;
    });

    const attemptUnless = (accepted: string, run: () => Promise<void>) =>
      attempt(run).pipe(
        Effect.catchTag("FileCallFailed", (error) =>
          error.code === accepted ? Effect.void : Effect.fail(error),
        ),
      );

    const openFile = (name: string, flags: string | number) =>
      Effect.acquireRelease(
        attempt(() => fs.open(name, flags), { discard: (late) => late.close() }),
        (handle) => finish(() => handle.close()),
      );

    const flush = (handle: fs.FileHandle) => attempt(() => handle.sync(), { patience: slowDisk });

    const flushFolder = (folder: string) =>
      openFile(folder, "r").pipe(
        Effect.flatMap(flush),
        Effect.catchTag("FileCallFailed", (error) =>
          error.code === "EINVAL" ? Effect.void : Effect.fail(error),
        ),
        Effect.scoped,
      );

    const place = Effect.fnUntraced(function* (from: string, file: StoredFile) {
      const target = yield* locate(file);
      const folder = path.dirname(target);

      yield* attemptUnless("EEXIST", () => fs.mkdir(itemFolder(file)));
      yield* attempt(() => fs.mkdir(folder, { recursive: true }));
      yield* attempt(() => fs.rename(from, target));

      for (let current = folder; current !== root; current = path.dirname(current)) {
        yield* flushFolder(current);
      }
    });

    const writing = new Map<
      string,
      { stop: Deferred.Deferred<void>; closed: Deferred.Deferred<void> }
    >();

    const stopWriter = Effect.fnUntraced(function* (draft: string) {
      const writer = writing.get(draft);

      if (writer) {
        yield* Deferred.succeed(writer.stop, undefined);
        yield* Deferred.await(writer.closed);
      }
    });

    const takeOver = (draft: string) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const writer = {
            stop: yield* Deferred.make<void>(),
            closed: yield* Deferred.make<void>(),
          };

          while (writing.has(draft)) {
            yield* stopWriter(draft);
          }

          writing.set(draft, writer);

          return writer;
        }),
        (writer) =>
          Effect.sync(() => {
            writing.delete(draft);
          }).pipe(Effect.andThen(Deferred.succeed(writer.closed, undefined))),
      );

    const partialFile = (folder: string, name: string) =>
      path.join(incoming, `${folder}.${createHash("sha256").update(name).digest("hex")}`);

    const offset = (folder: string, name: string) =>
      attempt(() => fs.lstat(partialFile(folder, name))).pipe(
        Effect.map((found) => (found.isFile() ? found.size : 0)),
        Effect.catchTag("FileMissing", () => Effect.succeed(0)),
        unavailable,
      );

    const prepareIncoming = attemptUnless("EEXIST", () => fs.mkdir(incoming));

    const makeDraft = Effect.gen(function* () {
      const draft = path.join(incoming, randomUUID());

      yield* Effect.addFinalizer(() =>
        attempt(() => fs.rm(draft, { force: true })).pipe(Effect.ignore),
      );

      yield* prepareIncoming;

      return draft;
    });

    const copyWhole = Effect.fnUntraced(function* (from: string, to: string) {
      yield* attempt(() => fs.copyFile(from, to, fs.constants.COPYFILE_FICLONE), {
        patience: slowDisk,
      });
      yield* openFile(to, "r+").pipe(Effect.flatMap(flush), Effect.scoped);
    });

    const openWhole = Effect.fnUntraced(function* (file: StoredContent) {
      const inLibrary = yield* folderOf(file);
      const folder = yield* attempt(() => fs.realpath(inLibrary));
      const target = yield* locate(file);
      const actual = yield* attempt(() => fs.realpath(target));

      if (!actual.startsWith(folder + path.sep)) {
        return null;
      }

      const handle = yield* openFile(actual, "r");
      const { size } = yield* attempt(() => handle.stat());

      return size === file.size ? handle : null;
    });

    const remove = (target: string): Effect.Effect<void, FileCallError> =>
      attempt(() => fs.lstat(target)).pipe(
        Effect.flatMap((found) =>
          found.isDirectory()
            ? attempt(() => fs.readdir(target)).pipe(
                Effect.flatMap(
                  Effect.forEach((name) => remove(path.join(target, name)), { discard: true }),
                ),
                Effect.andThen(attempt(() => fs.rmdir(target))),
              )
            : attempt(() => fs.unlink(target)),
        ),
        Effect.catchTag("FileMissing", () => Effect.void),
      );

    const removeFile = (target: string) =>
      attempt(() => fs.lstat(target)).pipe(
        Effect.flatMap((found) =>
          found.isDirectory() ? Effect.void : attempt(() => fs.unlink(target)),
        ),
      );

    const linkOnTheWayTo = Effect.fnUntraced(function* (target: string) {
      const names = path.relative(items, target).split(path.sep);

      const steps = names.map((_, index) => path.join(items, ...names.slice(0, index + 1)));

      for (const step of steps) {
        if ((yield* attempt(() => fs.lstat(step))).isSymbolicLink()) {
          return step;
        }
      }

      return target;
    });

    const abandoned = Effect.fnUntraced(
      function* (name: string, removed: ReadonlySet<string>) {
        const file = path.join(incoming, name);
        const [folder] = name.split(".", 1);

        if (folder && removed.has(folder)) {
          yield* stopWriter(file);

          yield* attempt(() => fs.rm(file, { force: true }));

          return;
        }

        if (writing.has(file)) {
          return;
        }

        const entry = yield* attempt(() => fs.lstat(file));
        const age = (yield* Clock.currentTimeMillis) - entry.mtimeMs;

        if (!entry.isDirectory() && age > Duration.toMillis(abandonedAfter)) {
          yield* attempt(() => fs.rm(file, { force: true }));
        }
      },
      Effect.catchTag("FileMissing", () => Effect.void),
    );

    return LibraryStorage.of({
      installation: attempt(() => fs.readFile(marker, "utf8")).pipe(
        Effect.map((text) => text.trim() || null),
        Effect.catchTag("FileMissing", () => Effect.succeed(null)),
        unavailable,
        Effect.withSpan("LibraryStorage.installation"),
      ),

      claim: Effect.fn("LibraryStorage.claim")(function* (installation) {
        const draft = path.join(incoming, randomUUID());
        yield* attempt(() => fs.mkdir(items, { recursive: true }));
        yield* attempt(() => fs.mkdir(incoming, { recursive: true }));
        yield* attempt(() => fs.writeFile(draft, `${installation}\n`, { flag: "wx", flush: true }));
        yield* attempt(() => fs.rename(draft, marker));
        yield* flushFolder(root);
      }, unavailable),

      space: attempt(() => fs.statfs(root)).pipe(
        Effect.map(({ bavail, blocks, bsize }) => ({
          free: bavail * bsize,
          total: blocks * bsize,
        })),
        unavailable,
        Effect.withSpan("LibraryStorage.space"),
      ),

      offset: Effect.fn("LibraryStorage.offset")(function* (folder, name, purpose) {
        if (purpose === "resume") {
          yield* stopWriter(partialFile(folder, name));
        }

        return yield* offset(folder, name);
      }),
      receive: Effect.fn("LibraryStorage.receive")(function* <E, R>(
        expected: ExpectedContent,
        content: Stream.Stream<Uint8Array, E, R>,
      ) {
        const { partial } = expected;

        const draft = partial
          ? partialFile(partial.folder, expected.path)
          : yield* makeDraft.pipe(unwritable);

        const damaged = new LibraryUploadDamaged({ path: expected.path });
        const start = partial?.offset ?? 0;

        const writer = partial ? yield* takeOver(draft) : null;
        const discard = attempt(() => fs.rm(draft, { force: true })).pipe(unwritable);

        if (partial) {
          yield* prepareIncoming.pipe(unwritable);

          const held = yield* offset(partial.folder, expected.path);

          if (start > 0 && held !== start) {
            return yield* damaged;
          }

          if (start === 0 && held >= expected.size) {
            yield* discard;
          }
        }

        const sha256 = yield* Effect.scoped(
          Effect.gen(function* () {
            const flags = fs.constants;

            const handle = yield* openFile(
              draft,
              partial ? flags.O_RDWR | flags.O_NOFOLLOW | (start === 0 ? flags.O_CREAT : 0) : "wx",
            ).pipe(unwritable);

            const hash = createHash("sha256");
            let size = 0;

            if (start > 0) {
              const buffer = new Uint8Array(chunkSize);

              while (size < start) {
                const length = Math.min(buffer.length, start - size);

                const { bytesRead } = yield* attempt(() =>
                  handle.read(buffer, 0, length, null),
                ).pipe(unavailable);

                if (!bytesRead) {
                  return yield* damaged;
                }

                hash.update(buffer.subarray(0, bytesRead));
                size += bytesRead;
              }

              if (expected.sha256 === null && hash.copy().digest("hex") !== partial?.prefix) {
                yield* discard;

                return yield* damaged;
              }
            }

            const append = Stream.runForEach(
              content,
              Effect.fnUntraced(function* (chunk) {
                size += chunk.byteLength;

                if (size > expected.size) {
                  yield* discard;

                  return yield* damaged;
                }

                hash.update(chunk);

                return yield* attempt(() => handle.writeFile(chunk)).pipe(
                  unwritable,
                  Effect.uninterruptible,
                );
              }),
            );

            yield* writer
              ? Effect.raceFirst(
                  append,
                  Deferred.await(writer.stop).pipe(Effect.andThen(Effect.interrupt)),
                )
              : append;
            const checksum = hash.digest("hex");

            if (size !== expected.size) {
              return yield* damaged;
            }

            if (expected.sha256 !== null && checksum !== expected.sha256) {
              yield* discard;

              return yield* damaged;
            }

            yield* flush(handle).pipe(unwritable);

            return checksum;
          }),
        );

        return {
          sha256,
          place: (version) => place(draft, { ...version, path: expected.path }).pipe(unwritable),
        };
      }),

      copy: Effect.fn("LibraryStorage.copy")(
        function* (file, version) {
          if ((yield* Effect.scoped(openWhole(file))) === null) {
            return false;
          }

          const source = yield* locate(file);
          const draft = yield* makeDraft;

          yield* attempt(() => fs.link(source, draft)).pipe(
            Effect.catchTag("FileCallFailed", () => copyWhole(source, draft)),
          );
          yield* place(draft, { ...version, path: file.path });

          return true;
        },
        Effect.catchTag(["FileMissing", "FileCallStalled"], () => Effect.succeed(false)),
        unwritable,
        Effect.scoped,
      ),

      read: Effect.fn("LibraryStorage.read")(function* (file, { start, length }) {
        const handle = yield* openWhole(file).pipe(
          Effect.catchTag("FileMissing", () => Effect.succeed(null)),
          unavailable,
        );

        if (handle === null) {
          return null;
        }

        const end = start + length;

        return Stream.unfold(
          start,
          Effect.fnUntraced(function* (position) {
            if (position >= end) {
              return undefined;
            }

            const buffer = new Uint8Array(Math.min(chunkSize, end - position));

            const { bytesRead } = yield* attempt(() =>
              handle.read(buffer, 0, buffer.byteLength, position),
            ).pipe(unavailable);

            if (bytesRead === 0) {
              return yield* new LibraryUnavailable({ reason: "Unreadable" });
            }

            return [buffer.subarray(0, bytesRead), position + bytesRead] as const;
          }),
        );
      }),

      size: Effect.fn("LibraryStorage.size")((file) =>
        locate(file).pipe(
          Effect.flatMap((target) => attempt(() => fs.lstat(target))),
          Effect.map((found) => (found.isFile() ? found.size : null)),
          Effect.catchTag("FileMissing", () => Effect.succeed(null)),
          unavailable,
        ),
      ),

      remove: Effect.fn("LibraryStorage.remove")(
        function* (stored) {
          const target = yield* "path" in stored ? locate(stored) : folderOf(stored);

          yield* linkOnTheWayTo(target).pipe(
            Effect.flatMap("path" in stored ? removeFile : remove),
            Effect.catchTag("FileMissing", () => Effect.void),
          );

          for (let folder = path.dirname(target); folder !== items; folder = path.dirname(folder)) {
            yield* attemptUnless("ENOTEMPTY", () => fs.rmdir(folder)).pipe(
              Effect.catchTag("FileMissing", () => Effect.void),
            );
          }
        },
        Effect.catchTag("FileMissing", () => Effect.void),
        unavailable,
      ),

      clearAbandoned: (removed) =>
        attempt(() => fs.readdir(incoming)).pipe(
          Effect.catchTag("FileMissing", () => Effect.succeed([])),
          Effect.flatMap(
            Effect.forEach((name: string) => abandoned(name, removed), { discard: true }),
          ),
          unavailable,
          Effect.withSpan("LibraryStorage.clearAbandoned"),
        ),
    });
  }),
);
