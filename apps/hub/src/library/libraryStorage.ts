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
  readonly partial?: { readonly folder: string; readonly offset: number; readonly prefix?: string };
  readonly path: string;
  readonly size: number;
  readonly sha256: string | null;
}

export interface StoredContent extends StoredFile {
  readonly size: number;
}

export interface FileRange {
  readonly start: number;
  readonly length: number;
}

interface StorageSpace {
  readonly free: number;
  readonly total: number;
}

interface ReceivedFile {
  readonly sha256: string;
  readonly place: (version: VersionFolder) => Effect.Effect<void, LibraryFull | LibraryUnavailable>;
}

export class LibraryStorage extends Context.Service<
  LibraryStorage,
  {
    readonly installation: Effect.Effect<string | null, LibraryUnavailable>;
    readonly claim: (installation: string) => Effect.Effect<void, LibraryUnavailable>;
    readonly space: Effect.Effect<StorageSpace, LibraryUnavailable>;
    readonly offset: (
      folder: string,
      path: string,
      purpose: "resume" | "reserve",
    ) => Effect.Effect<number, LibraryUnavailable>;
    readonly receive: <E, R>(
      expected: ExpectedContent,
      content: Stream.Stream<Uint8Array, E, R>,
    ) => Effect.Effect<
      ReceivedFile,
      E | LibraryFull | LibraryUnavailable | LibraryUploadDamaged,
      R | Scope.Scope
    >;
    readonly copy: (
      file: StoredContent,
      version: VersionFolder,
    ) => Effect.Effect<boolean, LibraryFull | LibraryUnavailable>;
    readonly read: (
      file: StoredContent,
      range: FileRange,
    ) => Effect.Effect<
      Stream.Stream<Uint8Array, LibraryUnavailable> | null,
      LibraryUnavailable,
      Scope.Scope
    >;
    readonly size: (file: StoredFile) => Effect.Effect<number | null, LibraryUnavailable>;
    readonly remove: (
      stored: VersionFolder | StoredFile,
    ) => Effect.Effect<void, LibraryUnavailable>;
    readonly clearAbandoned: (
      removed: ReadonlySet<string>,
    ) => Effect.Effect<void, LibraryUnavailable>;
  }
>()("fleetfrog/LibraryStorage") {}
