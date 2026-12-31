import { Schema } from "effect";

import { isStorableText } from "../domain/storableText.ts";
import { Id } from "../projects/projectFields.ts";
import { LibraryAuthor } from "./libraryEntries.ts";
import { LibraryVersion } from "./libraryItem.ts";

const name = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isPattern(/^[^\p{C}\p{DI}\p{Zl}\p{Zp}]+$/u),
);

export const agentDetails = {
  app: Schema.optionalKey(name),
  model: Schema.optionalKey(name),
};

export const longestComment = 10_000;

const text = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(longestComment),
  isStorableText,
);

const version = LibraryVersion.fields.version;

export const CommentOnLibrary = Schema.Union([
  Schema.Struct({
    id: Id,
    action: Schema.Literal("add"),
    text,
    version: Schema.optionalKey(version),
    ...agentDetails,
  }),
  Schema.Struct({ id: Id, action: Schema.Literal("edit"), comment: Id, text }),
  Schema.Struct({ id: Id, action: Schema.Literals(["resolve", "reopen", "delete"]), comment: Id }),
]);
export type CommentOnLibrary = typeof CommentOnLibrary.Type;

export const LibraryCommentReceipt = Schema.Struct({
  status: Schema.Literal("CommentedInLibrary"),
  item: Id,
  comment: Id,
  action: Schema.Literals(["add", "edit", "resolve", "reopen", "delete"]),
});
export type LibraryCommentReceipt = typeof LibraryCommentReceipt.Type;

export const LibraryComment = Schema.Struct({
  id: Id,
  version: Schema.NullOr(version),
  text: Schema.String,
  by: LibraryAuthor,
  at: Schema.String,
  editedAt: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(Schema.String),
  canEdit: Schema.Boolean,
  canResolve: Schema.Boolean,
  canDelete: Schema.Boolean,
});
export type LibraryComment = typeof LibraryComment.Type;

export const LibraryCommentResult = Schema.Union([
  LibraryCommentReceipt,
  Schema.Struct({
    applied: Schema.Literal("ApprovalRequested"),
    result: Schema.Struct({
      requestId: Id,
      state: Schema.Literal("Waiting"),
      link: Schema.String,
      expiresAt: Schema.String,
    }),
    help: Schema.String,
  }),
]);
