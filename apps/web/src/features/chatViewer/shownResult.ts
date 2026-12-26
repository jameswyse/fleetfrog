import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import {
  Link,
  showFilesTool,
  ShownFiles,
  shownFilesKey,
  ShownItem,
  showTool,
} from "@fleetfrog/protocol/library/shownItem";

export const Shown = UiSchema.TaggedEnum({
  Item: { item: ShownItem, files: Schema.NullOr(ShownFiles) },
  LinkOnly: { title: Schema.String, link: Link },
  Problem: { reason: Schema.NullOr(Schema.String) },
});
export type Shown = typeof Shown.Type;

const decodeResult = Schema.decodeUnknownOption(
  Schema.Struct({
    isError: Schema.optional(Schema.Boolean),
    content: Schema.optional(Schema.Unknown),
    structuredContent: Schema.optional(Schema.Unknown),
    _meta: Schema.optional(Schema.Unknown),
  }),
);

const decodeFailure = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Struct({
        text: Schema.fromJsonString(Schema.Struct({ message: Schema.String })),
      }),
    ]),
    [Schema.Unknown],
  ),
);

const decodeItem = Schema.decodeUnknownOption(ShownItem);
const decodeFiles = Schema.decodeUnknownOption(ShownFiles);
const decodeLink = Schema.decodeUnknownOption(Schema.Struct({ title: Schema.String, link: Link }));

const decodeAttachment = Schema.decodeUnknownOption(
  Schema.Struct({ [shownFilesKey]: Schema.Unknown }),
);

const reasonIn = (content: unknown) =>
  decodeFailure(content).pipe(
    Option.map(([{ text }]) => text.message),
    Option.getOrNull,
  );

export function readResult(result: unknown): Shown {
  const answer = Option.getOrUndefined(decodeResult(result));

  if (answer === undefined || answer.isError) {
    return Shown.Problem({ reason: reasonIn(answer?.content) });
  }

  const { structuredContent, _meta } = answer;

  const files = decodeAttachment(_meta).pipe(
    Option.flatMap((attached) => decodeFiles(attached[shownFilesKey])),
    Option.getOrNull,
  );

  return decodeItem(structuredContent).pipe(
    Option.map((item) => Shown.Item({ item, files })),
    Option.orElse(() => Option.map(decodeLink(structuredContent), (link) => Shown.LinkOnly(link))),
    Option.getOrElse(() => Shown.Problem({ reason: null })),
  );
}

export function readFiles(result: unknown) {
  const answer = Option.getOrUndefined(decodeResult(result));

  return {
    files: Option.getOrNull(decodeFiles(answer?.structuredContent)),
    reason: answer?.isError ? reasonIn(answer.content) : null,
  };
}

export function filesToolBeside(tool: string | null) {
  const suffix = [showTool, "library-show"].find((name) => tool?.endsWith(name));

  return tool && suffix ? tool.slice(0, -suffix.length) + showFilesTool : showFilesTool;
}
