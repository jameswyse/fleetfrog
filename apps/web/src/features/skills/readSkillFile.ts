import { Effect, Option, Predicate, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import { largestTextFile, SkillFile } from "@fleetfrog/protocol/skills/skillSet";

import { ComparedLine, compareText } from "../library/compare/compareText.ts";
import { prepareDocument, SavedDocument } from "../library/preview/markdown/prepareDocument.ts";
import { type ComparedMarkdown, compareMarkdown } from "../markdown/compareMarkdown.ts";
import { showInvisible } from "./showInvisible.ts";

export const largestShownFile = largestTextFile;

const encodeBytes = Schema.encodeSync(Schema.Uint8ArrayFromBase64);
const strictly = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const options = {
  error: ClientError,
  staleTime: "Infinity",
  idleTimeToLive: "1 minute",
} as const;

export const ShownContents = Schema.TaggedUnion({
  Text: { text: Schema.String },
  Document: { document: SavedDocument },
  Picture: { address: Schema.String },
  NotText: {},
  TooLarge: {},
});
export type ShownContents = typeof ShownContents.Type;

export const isMarkdown = (path: string) => mediaTypeOf(path) === "text/markdown";
export const isPicture = (path: string) => mediaTypeOf(path).startsWith("image/");

const readBytes = Effect.fnUntraced(function* (owner: string, { checksum }: SkillFile) {
  const api = yield* OwnerClient;

  return yield* api.request(owner, (client) =>
    client("ReadSkillFile", { checksum }).pipe(
      Effect.catchTag("InvalidAction", () => Effect.succeed(null)),
    ),
  );
});

const asText = (bytes: Uint8Array) =>
  Effect.try({ try: () => strictly.decode(bytes), catch: () => "NotText" as const }).pipe(
    Effect.option,
    Effect.map((text) =>
      Option.getOrNull(Option.filter(text, (decoded) => !decoded.includes("\0"))),
    ),
  );

export const readSkillText = Effect.fnUntraced(function* (owner: string, file: SkillFile) {
  const bytes = yield* readBytes(owner, file);

  return bytes && (yield* asText(bytes));
});

export class ReadSkillFile extends Query.Service<ReadSkillFile>()("Skills/file", {
  ...options,
  args: { owner: Schema.String, file: SkillFile },
  success: ShownContents,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<OwnerClient>(),
      (services) =>
        ({ owner, file }) =>
          Effect.gen(function* () {
            const type = mediaTypeOf(file.path);
            const drawn = isPicture(file.path);

            if (file.size > (drawn ? 4 * largestShownFile : largestShownFile)) {
              return ShownContents.make({ _tag: "TooLarge" });
            }

            const bytes = yield* readBytes(owner, file);

            if (bytes && drawn) {
              return ShownContents.make({
                _tag: "Picture",
                address: `data:${type};base64,${encodeBytes(bytes)}`,
              });
            }

            const text = bytes && (yield* asText(bytes));

            if (!Predicate.isString(text)) {
              return ShownContents.make({ _tag: "NotText" });
            }

            return type === "text/markdown"
              ? ShownContents.make({
                  _tag: "Document",
                  document: yield* prepareDocument(text, file.path, []),
                })
              : ShownContents.make({ _tag: "Text", text });
          }).pipe(Effect.provide(services)),
    ),
  );
}

const sides = {
  owner: Schema.String,
  before: Schema.NullOr(SkillFile),
  after: Schema.NullOr(SkillFile),
};

const Compared = Schema.declare(
  (value: unknown): value is ComparedMarkdown =>
    Predicate.hasProperty(value, "document") && Predicate.hasProperty(value, "earlierPictures"),
);

export const FileComparison = Schema.TaggedUnion({
  Lines: {
    lines: Schema.Array(ComparedLine),
    earlier: Schema.Literals(["Shown", "NotText", "TooLarge"]),
  },
  Documents: { before: SavedDocument, after: SavedDocument, compared: Compared },
  NotText: {},
  TooLarge: {},
});
export type FileComparison = typeof FileComparison.Type;

const sideText = (owner: string, file: SkillFile | null) =>
  file === null ? Effect.succeed("") : readSkillText(owner, file);

const isTooLarge = (file: SkillFile | null) => file !== null && file.size > largestShownFile;

export class CompareSkillFile extends Query.Service<CompareSkillFile>()("Skills/comparison", {
  ...options,
  args: { ...sides, formatted: Schema.Boolean },
  success: FileComparison,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<OwnerClient>(),
      (services) =>
        ({ owner, before, after, formatted }) =>
          Effect.gen(function* () {
            if (isTooLarge(after) || (after === null && isTooLarge(before))) {
              return FileComparison.make({ _tag: "TooLarge" });
            }

            const [earlier, later] = yield* Effect.all(
              [
                isTooLarge(before) ? Effect.succeed(null) : sideText(owner, before),
                sideText(owner, after),
              ],
              { concurrency: 2 },
            );

            if (later === null || (after === null && earlier === null)) {
              return FileComparison.make({ _tag: "NotText" });
            }

            if (earlier === null) {
              return FileComparison.make({
                _tag: "Lines",
                lines: compareText("", showInvisible(later)),
                earlier: isTooLarge(before) ? "TooLarge" : "NotText",
              });
            }

            if (!formatted) {
              return FileComparison.make({
                _tag: "Lines",
                lines: compareText(showInvisible(earlier), showInvisible(later)),
                earlier: "Shown",
              });
            }

            const path = (after ?? before)?.path ?? "";

            const [first, second] = yield* Effect.all([
              prepareDocument(earlier, path, []),
              prepareDocument(later, path, []),
            ]);

            const source = ({ text, emoji, properties }: SavedDocument) => ({
              text: text.slice(properties.length),
              properties: properties.rows,
              emoji,
            });

            return FileComparison.make({
              _tag: "Documents",
              before: first,
              after: second,
              compared: compareMarkdown(source(first), source(second)),
            });
          }).pipe(Effect.provide(services)),
    ),
  );
}

export const refreshSkillFiles = Command.make("Skills/refreshFiles", {}, () =>
  Effect.all([ReadSkillFile.invalidate(), CompareSkillFile.invalidate()]).pipe(
    Effect.as(Component.noop),
  ),
);
