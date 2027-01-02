import { Schema } from "effect";

import { addressUnder, libraryFolderAddress } from "@fleetfrog/protocol/library/libraryItem";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import type { PreviewFile } from "./previewFile.ts";

export const FileVersions = Schema.ReadonlyMap(
  Schema.String,
  Schema.Struct({ sha256: Schema.String, version: Schema.Int }),
);
type FileVersions = typeof FileVersions.Type;

type SavedFile = LibraryItem["shown"]["files"][number];

const readingOtherFiles = new Set(["text/html", "model/gltf+json", "model/gltf-binary"]);
const loadsOtherFiles = ({ mediaType }: SavedFile) => readingOtherFiles.has(mediaType);

export function followFiles(
  previous: FileVersions,
  {
    version,
    versions,
    files,
  }: {
    readonly version: number;
    readonly versions: ReadonlyArray<number>;
    readonly files: ReadonlyArray<SavedFile>;
  },
): FileVersions {
  return new Map(
    files.flatMap((file) => {
      if (file.missing) {
        return [];
      }

      const known = previous.get(file.path);

      const unchanged =
        known?.sha256 === file.sha256 && versions.includes(known.version) && !loadsOtherFiles(file);

      return [[file.path, unchanged ? known : { sha256: file.sha256, version }] as const];
    }),
  );
}

export const addressIn =
  (item: string, version: number, followed: FileVersions) =>
  ({ path, size, mediaType, missing }: SavedFile): PreviewFile => {
    const from = followed.get(path)?.version ?? version;

    return {
      path,
      size,
      mediaType,
      missing,
      version: from,
      address: addressUnder(libraryFolderAddress(item, from), path),
    };
  };
