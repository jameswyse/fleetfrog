import { Schema } from "effect";

import { AppRoute } from "#/app/routes.ts";
import { LibraryEntry } from "@fleetfrog/protocol/library/libraryEntries";
import {
  LibraryMatch,
  libraryFolderAddress,
  libraryFolderDownloadAddress,
} from "@fleetfrog/protocol/library/libraryItem";

import { openedFrom } from "../../projects/openedFrom.ts";
import { downloadAddress } from "../itemDetails.ts";

export const Entry = Schema.Struct({
  ...LibraryEntry.fields,
  match: Schema.optionalKey(LibraryMatch),
});
export type Entry = typeof Entry.Type;

export const Request = Schema.Struct({
  action: Schema.Literals([
    "Edit",
    "Pin",
    "Archive",
    "Restore",
    "Trash",
    "Copy",
    "Upload",
    "Create",
    "Lift",
  ]),
  entry: Entry,
});
export type Request = typeof Request.Type;

export const projectFolder = (entry: Entry) => entry.parent === null && entry.project !== null;

export const nameOf = (entry: Entry) =>
  entry.folder ? entry.name : entry.name.replace(/(?<=.)\.[^./\s]{1,15}$/u, "");

export const filesOf = (id: string) => AppRoute.Library.href({ search: { directory: id } });

export const addressOf = (entry: Entry, project: string | null) =>
  entry.folder && !entry.folder.opensTo && !entry.folder.keepTogether
    ? filesOf(entry.id)
    : AppRoute.LibraryItem.href({ params: { item: entry.id }, search: openedFrom(project) });

export const downloadOf = (
  { id, contents, folder, archived }: Entry,
  {
    canDownload = true,
    fileDownload = null,
  }: {
    readonly canDownload?: boolean;
    readonly fileDownload?: string | null;
  } = {},
) => {
  if (!canDownload) {
    return null;
  }

  if (folder) {
    if (archived) {
      return folder.keepTogether && contents && !contents.missing
        ? libraryFolderAddress(id, contents.version)
        : null;
    }

    return folder.files > 0 ? libraryFolderDownloadAddress(id) : fileDownload;
  }

  return contents?.lead && !contents.missing
    ? downloadAddress(id, contents.version, contents.lead.path)
    : null;
};
