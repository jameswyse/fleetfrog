import { isUtf8 } from "node:buffer";

import {
  isText,
  kindOf,
  leadOf,
  mediaTypeOf,
  type LibraryKind,
} from "@fleetfrog/protocol/library/libraryFiles";

export const maximumBodyBytes = 1024 * 1024;

export const keepsBody = ({ path, size }: { readonly path: string; readonly size: number }) =>
  size <= maximumBodyBytes && isText(mediaTypeOf(path));

export function readableText(chunks: readonly Uint8Array[]) {
  const contents = Buffer.concat(chunks);

  return isUtf8(contents) && !contents.includes(0) ? contents.toString("utf8") : null;
}

const checkbox = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s/u;
const heading = /^\s*#/u;

function isTaskList(markdown: string) {
  const lines = markdown.split("\n").filter((line) => line.trim() !== "" && !heading.test(line));

  return lines.filter((line) => checkbox.test(line)).length * 2 > lines.length;
}

interface SavedFile {
  readonly path: string;
  readonly body: string | null;
}

export function describeFiles(
  files: readonly [SavedFile, ...SavedFile[]],
  chosen: LibraryKind | null,
) {
  const [first, ...rest] = files;
  const named = (file: SavedFile) => ({ ...file, mediaType: mediaTypeOf(file.path) });
  const all = [named(first), ...rest.map(named)] as const;
  const kind = chosen ?? kindOf(all);
  const lead = leadOf(kind, all);

  const tasks =
    chosen === null &&
    kind === "document" &&
    lead.mediaType === "text/markdown" &&
    isTaskList(lead.body ?? "");

  return { kind: tasks ? "tasks" : kind, lead: all.indexOf(lead) } as const;
}
