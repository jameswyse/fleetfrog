import { Effect, Schema } from "effect";

import type { Node } from "yaml";

export const FrontMatter = Schema.Struct({
  length: Schema.Int,
  rows: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
});

const isText = Schema.is(Schema.String);
const none: typeof FrontMatter.Type = { length: 0, rows: [] };

export const taskMatching = (text: string, headerLength: number) =>
  headerLength === 0 && /^\uFEFF?---[ \t]*\r?\n/u.test(text) ? "document" : "words";

export function frontMatter(text: string): Effect.Effect<typeof FrontMatter.Type> {
  const match =
    /^\uFEFF?---[ \t]*\r?\n([\s\S]*?\n)(?:---|\.\.\.)(?:[ \t]+(?:#[^\r\n]*)?)?(?:\r?\n|$)/u.exec(
      text,
    );

  const source = match?.[1];

  if (!match || !source || source.length > 16384) {
    return Effect.succeed(none);
  }

  return Effect.tryPromise({
    try: async () => {
      const { isMap, isScalar, isSeq, isNode, parseDocument, stringify, visit, isAlias } =
        await import("yaml");

      const { contents, errors, warnings } = parseDocument(source, { schema: "failsafe" });

      if (
        !isMap(contents) ||
        errors.length > 0 ||
        warnings.length > 0 ||
        contents.items.length === 0
      ) {
        return none;
      }

      const anchors = new Set<string>();
      const unresolved = new Set<string>();
      visit(contents, {
        Node: (_, node) => {
          if (isAlias(node)) {
            if (!anchors.has(node.source)) {
              unresolved.add(node.source);
            }
          } else if (node.anchor) {
            anchors.add(node.anchor);
          }
        },
      });

      if (unresolved.size > 0) {
        return none;
      }

      const display = (value: Node) => {
        if (isScalar(value) && isText(value.value)) {
          return value.value;
        }

        if (
          isSeq(value) &&
          value.items.length > 0 &&
          value.items.every((entry) => isScalar(entry))
        ) {
          const labels = value.items.map((entry) => entry.value);

          if (labels.every((label) => isText(label) && label !== "" && !/[,[\]\n]/u.test(label))) {
            return labels.join(", ");
          }
        }

        return stringify(value, { schema: "failsafe", verifyAliasOrder: false }).trimEnd();
      };

      const rows = [];

      for (const { key, value } of contents.items) {
        if (!isScalar(key) || !isText(key.value) || !isNode(value)) {
          return none;
        }

        rows.push({ name: key.value, value: display(value) });
      }

      return { length: match[0].length, rows };
    },
    catch: () => "InvalidFrontMatter" as const,
  }).pipe(Effect.orElseSucceed(() => none));
}
