import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { FilePath, LibraryFile, LibraryKind } from "./libraryFiles.ts";
import { LibraryItem, LibraryVersion } from "./libraryItem.ts";

export const chatPath = "/chat";
export const chatViewerPath = `${chatPath}/viewer.js`;

export const showTool = "library-show";
export const showFilesTool = "library-show-files";
export const shownFilesKey = "fleetfrog.dev/library-files";

const Link = Schema.String.check(Schema.isPattern(/^https?:\/\//u));

export const ShownItem = Schema.Struct({
  ...LibraryVersion.fields,
  title: LibraryItem.fields.title,
  kind: LibraryKind,
  link: Link,
});
export type ShownItem = typeof ShownItem.Type;

export const ShownFile = Schema.Struct({ ...LibraryFile.fields, missing: Schema.Boolean });
export type ShownFile = typeof ShownFile.Type;

export const ShownFiles = Schema.Struct({
  address: Link,
  expiresAt: Schema.String,
  lead: FilePath,
  files: Schema.Array(ShownFile),
  fileCount: Count,
});
export type ShownFiles = typeof ShownFiles.Type;
