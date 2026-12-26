import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { LibraryFile } from "./libraryFiles.ts";
import {
  LibraryArchived,
  LibraryDecision,
  LibraryItem,
  LibraryKindName,
  LibraryVersion,
} from "./libraryItem.ts";

export const chatPath = "/chat";
export const chatViewerPath = `${chatPath}/viewer.js`;

export const showTool = "library-display";
export const showFilesTool = "library-display-files";
export const shownFilesKey = "fleetfrog.dev/library-files";

export const Link = Schema.String.check(Schema.isPattern(/^https?:\/\//u));

export const ShownItem = Schema.Struct({
  ...LibraryVersion.fields,
  title: LibraryItem.fields.title,
  archived: Schema.optionalKey(
    Schema.Struct({
      ...LibraryArchived.fields,
      replacement: Schema.NullOr(
        Schema.Struct({ ...LibraryArchived.fields.replacement.members[0].fields, link: Link }),
      ),
    }),
  ),
  decisions: Schema.optionalKey(Schema.Array(LibraryDecision)),
  kind: LibraryKindName,
  link: Link,
});
export type ShownItem = typeof ShownItem.Type;

export const ShownFile = Schema.Struct({ ...LibraryFile.fields, missing: Schema.Boolean });
export type ShownFile = typeof ShownFile.Type;

export const ShownFiles = Schema.Struct({
  address: Link,
  lead: ShownFile,
  files: Schema.Array(ShownFile),
  fileCount: Count,
});
export type ShownFiles = typeof ShownFiles.Type;
