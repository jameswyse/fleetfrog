import { isUtf8 } from "node:buffer";

import { Effect } from "effect";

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

export const describeFiles = Effect.fnUntraced(function* <E, R>(
  paths: readonly [string, ...string[]],
  chosen: LibraryKind | null,
  readBody: (position: number) => Effect.Effect<string | null, E, R>,
) {
  const [first, ...rest] = paths;
  const named = (path: string) => ({ path, mediaType: mediaTypeOf(path) });
  const files = [named(first), ...rest.map(named)] as const;
  const kind = chosen ?? kindOf(files);
  const leadFile = leadOf(kind, files);
  const lead = files.indexOf(leadFile);

  const tasks =
    chosen === null &&
    kind === "document" &&
    leadFile.mediaType === "text/markdown" &&
    isTaskList((yield* readBody(lead)) ?? "");

  return { kind: tasks ? ("tasks" as const) : kind, lead };
});
