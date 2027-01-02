import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { Checksum, FileToSave, filesOf } from "../library/libraryFiles.ts";

export const maximumSkillFiles = 512;
export const maximumSkillBytes = 16 * 1024 * 1024;
export const maximumSetItems = 300;
export const maximumSetBytes = 64 * 1024 * 1024;
export const largestTextFile = 1_000_000;

export const instructionFiles = ["AGENTS.md", "CLAUDE.md"] as const;
export const skillEntryFile = "SKILL.md";

const InstructionFile = Schema.Literals(instructionFiles);
export const isInstructionFile = Schema.is(InstructionFile);

export const SkillName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    expected: "a skill name with lowercase letters, numbers and single hyphens",
  }),
);

export const ItemName = Schema.Union([InstructionFile, SkillName]);
export type ItemName = typeof ItemName.Type;

export const SkillFilePath = FileToSave.fields.path.check(
  Schema.makeFilter((path) => !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(path), {
    expected: "a path without invisible characters",
  }),
);

export const SkillFile = Schema.Struct({
  path: SkillFilePath,
  checksum: Checksum,
  size: Count,
  executable: Schema.Boolean,
});
export type SkillFile = typeof SkillFile.Type;

export const SkillSource = Schema.Struct({
  repository: Schema.String,
  path: Schema.String,
  ref: Schema.String,
  commit: Schema.String,
});
export type SkillSource = typeof SkillSource.Type;

export const SkillItem = Schema.Struct({
  name: ItemName,
  description: Schema.NullOr(Schema.String),
  source: Schema.NullOr(SkillSource),
  files: filesOf(SkillFile),
  checksum: Checksum,
});
export type SkillItem = typeof SkillItem.Type;

export const VersionNumber = Schema.Int.check(Schema.isGreaterThan(0));

export const SkillVersion = Schema.Struct({
  number: VersionNumber,
  checksum: Checksum,
  publishedAt: Schema.DateTimeUtcFromString,
  changed: Schema.Array(ItemName),
  restoredFrom: Schema.NullOr(VersionNumber),
  requestedBy: Schema.NullOr(Schema.String),
});
export type SkillVersion = typeof SkillVersion.Type;

export const SkillVersionContents = Schema.Struct({
  ...SkillVersion.fields,
  items: Schema.Array(SkillItem),
});
export type SkillVersionContents = typeof SkillVersionContents.Type;

export const DraftChange = Schema.Struct({
  name: ItemName,
  item: Schema.NullOr(SkillItem),
  editedAt: Schema.DateTimeUtcFromString,
  editedBy: Schema.NullOr(Schema.String),
});
export type DraftChange = typeof DraftChange.Type;

export const PublishRequest = Schema.Struct({
  id: Schema.String,
  client: Schema.NullOr(Schema.String),
  requestedAt: Schema.DateTimeUtcFromString,
  names: Schema.NullOr(Schema.Array(ItemName)),
});
export type PublishRequest = typeof PublishRequest.Type;

export const SkillSet = Schema.Struct({
  published: Schema.NullOr(SkillVersionContents),
  draft: Schema.Array(DraftChange),
  versions: Schema.Array(SkillVersion),
  requests: Schema.Array(PublishRequest),
});
export type SkillSet = typeof SkillSet.Type;

const ItemState = Schema.Struct({
  name: ItemName,
  checksum: Schema.NullOr(Checksum),
});
export type ItemState = typeof ItemState.Type;

export const DraftEdit = Schema.TaggedUnion({
  ChangeFiles: {
    write: Schema.Array(
      Schema.Struct({
        path: SkillFilePath,
        contents: Schema.Uint8ArrayFromBase64,
        append: Schema.optionalKey(Schema.Boolean),
        executable: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(
      Schema.makeFilter((files) => new Set(files.map(({ path }) => path)).size === files.length, {
        expected: "each path once",
      }),
    ),
    remove: Schema.Array(SkillFilePath),
  },
  RemoveItem: {},
  DiscardChange: {},
});
export type DraftEdit = typeof DraftEdit.Type;

export const EditDraft = Schema.Struct({ ...ItemState.fields, edit: DraftEdit });
export type EditDraft = typeof EditDraft.Type;

export const DraftReceipt = Schema.Struct({ checksum: Schema.NullOr(Checksum) });

const after = Schema.NullOr(VersionNumber);

export const PublishSkills = Schema.Struct({ after, changes: Schema.NonEmptyArray(ItemState) });
export type PublishSkills = typeof PublishSkills.Type;

export const RestoreSkills = Schema.Struct({ after: VersionNumber, version: VersionNumber });
export type RestoreSkills = typeof RestoreSkills.Type;

export const AskToPublish = Schema.Struct({
  names: Schema.optionalKey(Schema.NonEmptyArray(ItemName)),
});
export type AskToPublish = typeof AskToPublish.Type;
