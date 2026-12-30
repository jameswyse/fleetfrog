import { Schema } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";

const Path = Schema.NonEmptyString.check(Schema.isMaxLength(4096));
const Id = Schema.String.check(Schema.isUUID());
const Names = Schema.Array(Path).check(Schema.isMinLength(1), Schema.isMaxLength(20000));

const File = Schema.Struct({
  path: Path,
  size: Count,
  modified: Schema.String.check(Schema.isPattern(/^\d{1,20}$/u)),
  executable: Schema.Boolean,
});

const Manifest = Schema.Struct({
  id: Id,
  source: Path,
  destination: Path,
  files: Schema.Array(File).check(Schema.isMinLength(1), Schema.isMaxLength(20000)),
});

const omitted = Schema.optionalKey(
  Schema.Struct({
    count: Count,
    items: Schema.Array(
      Schema.Struct({
        path: Path,
        reason: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
      }),
    ).check(Schema.isMaxLength(100)),
  }),
);

const List = { receive: Schema.Boolean, folder: Path };

const Listed = {
  roots: Names,
  folder: Path,
  entries: Schema.Array(Schema.Struct({ name: Path, size: Schema.NullOr(Count) })).check(
    Schema.isMaxLength(20000),
  ),
};

const Selection = { folder: Path, names: Names, destination: Path };

const Progress = {
  Running: { bytes: Count },
  Reconnecting: { bytes: Count },
  Complete: {},
  Cancelled: {},
  Failed: { message: Schema.String },
};

export const TransferCommand = Schema.TaggedUnion({
  List: { ...List, rootsOnly: Schema.optionalKey(Schema.Boolean) },
  Offer: {
    id: Id,
    peer: MachineId,
    ...Selection,
    legacyReceiver: Schema.optionalKey(Schema.Boolean),
  },
  Check: { peer: MachineId, manifest: Manifest },
  Start: { id: Id, replace: Schema.Boolean },
  Poll: { id: Id },
  Cancel: { id: Id },
});
export type TransferCommand = typeof TransferCommand.Type;

export const TransferReply = Schema.TaggedUnion({
  Listed,
  Offered: { manifest: Manifest, omitted },
  Checked: {
    folder: Path,
    previous: Schema.Array(Schema.NullOr(Count)).check(Schema.isMaxLength(20000)),
  },
  ...Progress,
});
export type TransferReply = typeof TransferReply.Type;

export const FileRequest = Schema.TaggedUnion({
  Active: { machine: MachineId },
  List: { machine: MachineId, ...List },
  Review: { machine: MachineId, to: MachineId, ...Selection },
  Send: { id: Id, replace: Schema.Boolean },
  Status: { id: Id },
  Cancel: { id: Id },
});
export type FileRequest = typeof FileRequest.Type;

export const FileReview = Schema.Struct({
  id: Id,
  machine: MachineId,
  to: MachineId,
  source: Path,
  destination: Path,
  files: Schema.Array(Schema.Struct({ path: Path, size: Count, previous: Schema.NullOr(Count) })),
  total: Count,
  omitted,
  client: Schema.NullOr(Schema.String),
});
export type FileReview = typeof FileReview.Type;

export const FileResult = Schema.TaggedUnion({
  Idle: {},
  Cancelling: { id: Id, bytes: Count, total: Count },
  Listed,
  Review: FileReview.fields,
  Approval: { id: Id, url: Schema.String },
  Running: { id: Id, bytes: Count, total: Count },
  Reconnecting: { id: Id, bytes: Count, total: Count },
  Complete: { id: Id, total: Count },
  Cancelled: {},
  Failed: { message: Schema.String },
});
export type FileResult = typeof FileResult.Type;
