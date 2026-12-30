import { Schema } from "effect";

import { Count } from "./count.ts";
import { Compaction, identifier, instant, LineNumber, ordinal, ToolOutcome } from "./history.ts";
import { isStorableText } from "./storableText.ts";

const text = Schema.String.check(Schema.isMaxLength(1024), isStorableText);
const present = Schema.optionalKey(Schema.Literal(true));

const link = Schema.optionalKey(identifier);
const event = Schema.optionalKey(ordinal);
const started = { key: identifier, at: Schema.optionalKey(instant) };
const spanned = { ...started, until: Schema.optionalKey(instant) };

const ChangedFile = Schema.Struct({
  path: text,
  added: Count,
  removed: Count,
  line: Schema.optionalKey(LineNumber),
});

export const SessionActivity = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("skill"),
    ...started,
    event,
    characters: Count.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
    notice: present,
    command: link,
    reattached: link,
  }),
  Schema.Struct({
    kind: Schema.Literal("turn"),
    ...spanned,
    event,
    request: link,
    outcome: Schema.optionalKey(Schema.Literals(["finished", "interrupted", "failed"])),
    error: Schema.optionalKey(text),
    firstToken: Schema.optionalKey(Count),
  }),
  Schema.Struct({
    kind: Schema.Literal("response"),
    ...started,
    event,
    turn: link,
    stop: Schema.optionalKey(identifier),
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    ...spanned,
    event,
    turn: link,
    call: link,
    outcome: Schema.optionalKey(ToolOutcome),
    exitCode: Schema.optionalKey(Schema.Int),
    error: Schema.optionalKey(text),
    hiddenFailure: Schema.optionalKey(identifier),
    permission: Schema.optionalKey(identifier),
    background: present,
    shortened: present,
    files: Schema.optionalKey(Schema.NonEmptyArray(ChangedFile).check(Schema.isMaxLength(50))),
    name: Schema.optionalKey(text),
    target: Schema.optionalKey(text),
  }),
  Schema.Struct({
    kind: Schema.Literal("compaction"),
    ...started,
    event,
    turn: link,
    ...Compaction.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent"),
    ...spanned,
    event,
    turn: link,
    call: link,
    outcome: Schema.optionalKey(Schema.Literals(["finished", "failed", "cancelled"])),
    type: Schema.optionalKey(text),
    model: Schema.optionalKey(identifier),
    effort: Schema.optionalKey(identifier),
  }),
  Schema.Struct({
    kind: Schema.Literal("settings"),
    ...started,
    version: Schema.optionalKey(text),
    effort: Schema.optionalKey(text),
    mode: Schema.optionalKey(text),
    branch: Schema.optionalKey(text),
    context: Schema.optionalKey(Count),
  }),
  Schema.Struct({
    kind: Schema.Literal("message"),
    ...spanned,
    turn: link,
    outcome: Schema.Literals(["delivered", "cancelled"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("unread"),
    ...started,
    row: identifier,
    version: Schema.optionalKey(text),
  }),
]);
export type SessionActivity = typeof SessionActivity.Type;
