import { hash } from "node:crypto";

import { Effect, identity, Order, Result, Schema } from "effect";
import { parse } from "yaml";

import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { isStorableText } from "@fleetfrog/protocol/domain/storableText";
import {
  isInstructionFile,
  maximumSkillBytes,
  maximumSkillFiles,
  skillEntryFile,
  SkillItem,
} from "@fleetfrog/protocol/skills/skillSet";

import type { ItemName, SkillFile, SkillSource } from "@fleetfrog/protocol/skills/skillSet";

export const refuse = (reason: string) => Effect.fail(new InvalidAction({ reason }));

const digest = (value: unknown) => hash("sha256", JSON.stringify(value));

const byPath = Order.mapInput(Order.String, ({ path }: SkillFile) => path);

interface ItemParts {
  readonly name: ItemName;
  readonly source: SkillSource | null;
  readonly files: readonly SkillFile[];
}

const itemChecksum = ({ name, source, files }: ItemParts) =>
  digest([
    name,
    source && [source.repository, source.path, source.ref, source.commit],
    files.map(({ path, checksum, executable }) => [path, checksum, executable]),
  ]);

export const setChecksum = (items: readonly SkillItem[]) =>
  digest(items.map(({ name, checksum }) => [name, checksum]));

const frontmatter = /^\uFEFF?---[ \t]*\r?\n(?<fields>[\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

const maximumFrontmatter = 16 * 1024;

const decodeEntry = Schema.decodeUnknownResult(
  Schema.Struct({
    name: Schema.Trim.check(Schema.isMinLength(1)),
    description: Schema.Trim.check(Schema.isMinLength(1), isStorableText),
  }),
);

const readText = (data: Uint8Array) =>
  Result.try(() => new TextDecoder("utf-8", { fatal: true }).decode(data));

export const readEntry = (data: Uint8Array) =>
  readText(data).pipe(
    Result.flatMap((text) =>
      Result.try(() =>
        decodeEntry(
          parse(frontmatter.exec(text.slice(0, maximumFrontmatter))?.groups?.fields ?? ""),
        ),
      ),
    ),
    Result.flatMap(identity),
    Result.getOrNull,
  );

const decodeItem = Schema.decodeUnknownEffect(Schema.toType(SkillItem));

const finishItem = (parts: ItemParts, description: string | null) =>
  decodeItem({ ...parts, description, checksum: itemChecksum(parts) }).pipe(
    Effect.catchTag("SchemaError", () =>
      refuse(
        "Two files have the same path, or a file and a folder do. Upper and lower case count as the same.",
      ),
    ),
  );

export const buildItem = Effect.fnUntraced(function* <E, R>(
  { name, source, files }: ItemParts,
  read: (file: SkillFile) => Effect.Effect<Uint8Array, E, R>,
) {
  const sorted = files.toSorted(byPath);

  if (sorted.reduce((total, { size }) => total + size, 0) > maximumSkillBytes) {
    return yield* refuse(`${name} can be up to 16 MiB.`);
  }

  if (isInstructionFile(name)) {
    const [file, ...others] = sorted;

    if (!file || others.length > 0 || file.path !== name || file.executable) {
      return yield* refuse(`${name} can hold only ${name} itself.`);
    }

    if (Result.isFailure(readText(yield* read(file)))) {
      return yield* refuse(`${name} needs to be UTF-8 text.`);
    }

    return yield* finishItem({ name, source: null, files: sorted }, null);
  }

  if (sorted.length > maximumSkillFiles) {
    return yield* refuse(`A skill can have up to ${maximumSkillFiles} files.`);
  }

  const entryFile = sorted.find(({ path }) => path === skillEntryFile);
  const entry = entryFile && readEntry(yield* read(entryFile));

  if (!entry) {
    return yield* refuse(
      `${name} needs a ${skillEntryFile} that starts with a name and description between --- lines.`,
    );
  }

  return yield* finishItem({ name, source, files: sorted }, entry.description);
});
