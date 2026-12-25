import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command, Component, Query } from "effect/ui";

import { readWholeText, TextNotEditable } from "../editing/readWholeText.ts";
import { FileUnread } from "../preview/ReadText.ts";
import { ComparedLine, compareText } from "./compareText.ts";

export const ComparedFile = Schema.Struct({ address: Schema.String, size: Schema.Int });

const comparedFiles = { before: ComparedFile, after: ComparedFile };

export class ReadChanges extends Query.Service<ReadChanges>()("Library/changes", {
  args: comparedFiles,
  success: Schema.Array(ComparedLine),
  error: Schema.Union([FileUnread, TextNotEditable]),
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (http) => {
      const read = ({ address, size }: typeof ComparedFile.Type) =>
        readWholeText(http, address, size);

      return ({ before, after }) =>
        Effect.map(
          Effect.all([read(before), read(after)], { concurrency: 2 }),
          ([earlier, later]) => compareText(earlier, later),
        );
    }),
  );
}

export const refreshChanges = Command.make(
  "Library/refreshChanges",
  { args: comparedFiles },
  (files) => ReadChanges.invalidate(files).pipe(Effect.as(Component.noop)),
);
