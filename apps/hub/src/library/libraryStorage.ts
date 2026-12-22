import { Context } from "effect";

import type { Effect, Scope, Stream } from "effect";

import type {
  LibraryFull,
  LibraryUnavailable,
  LibraryUploadDamaged,
} from "@fleetfrog/protocol/library/libraryItem";

export interface VersionFolder {
  readonly item: string;
  readonly folder: string;
}

export interface StoredFile extends VersionFolder {
  readonly path: string;
}

export interface ExpectedContent {
  readonly path: string;
  readonly size: number;
  readonly sha256: string | null;
}

export interface FileRange {
  readonly start: number;
  readonly length: number;
}

export interface StorageSpace {
  readonly free: number;
  readonly total: number;
}

export interface ReceivedFile {
  readonly sha256: string;
  readonly place: (version: VersionFolder) => Effect.Effect<void, LibraryFull | LibraryUnavailable>;
}

export type StorageNote = "library" | "sweep";

export class LibraryStorage extends Context.Service<
  LibraryStorage,
  {
    readonly prepare: Effect.Effect<void, LibraryUnavailable>;
    readonly readNote: (note: StorageNote) => Effect.Effect<string | null, LibraryUnavailable>;
    readonly writeNote: (
      note: StorageNote,
      text: string,
    ) => Effect.Effect<void, LibraryUnavailable>;
    readonly space: Effect.Effect<StorageSpace, LibraryUnavailable>;
    readonly receive: <E, R>(
      expected: ExpectedContent,
      content: Stream.Stream<Uint8Array, E, R>,
    ) => Effect.Effect<
      ReceivedFile,
      E | LibraryFull | LibraryUnavailable | LibraryUploadDamaged,
      R | Scope.Scope
    >;
    readonly read: (
      file: StoredFile,
      range: FileRange,
    ) => Effect.Effect<
      Stream.Stream<Uint8Array, LibraryUnavailable> | null,
      LibraryUnavailable,
      Scope.Scope
    >;
    readonly size: (file: StoredFile) => Effect.Effect<number | null, LibraryUnavailable>;
    readonly remove: (version: VersionFolder) => Effect.Effect<void, LibraryUnavailable>;
    readonly clearAbandoned: Effect.Effect<void, LibraryUnavailable>;
  }
>()("fleetfrog/LibraryStorage") {}
