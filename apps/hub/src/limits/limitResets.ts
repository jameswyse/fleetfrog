import { randomUUID } from "node:crypto";

import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LimitTool, LimitWindow } from "@fleetfrog/protocol/domain/limits";

import { JsonColumn } from "../persistence/database.ts";
import { ComparedReading, isOutOfOrder, noticeResets } from "./noticeResets.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const ReadingColumn = JsonColumn(ComparedReading);
const encodeReading = Schema.encodeSync(ReadingColumn);

const decodeKnown = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ reading: ReadingColumn })),
);

const LimitResetRecord = Schema.Struct({
  id: Schema.String,
  tool: LimitTool,
  account: Schema.String,
  plan: Schema.NullOr(Schema.String),
  name: LimitWindow.fields.name,
  minutes: LimitWindow.fields.minutes,
  usedPercent: LimitWindow.fields.usedPercent,
  kind: Schema.Literals(["scheduled", "early", "saved"]),
  dueAt: Schema.DateTimeUtcFromDate,
  lastReadAt: Schema.DateTimeUtcFromDate,
  noticedAt: Schema.DateTimeUtcFromDate,
});

const decodeResets = Schema.decodeUnknownEffect(Schema.Array(LimitResetRecord));

export const recordResets = Effect.fnUntraced(function* ({
  owner,
  tool,
  account,
  reading,
}: {
  readonly owner: UserId;
  readonly tool: typeof LimitTool.Type;
  readonly account: string;
  readonly reading: ComparedReading;
}) {
  const sql = yield* SqlClient.SqlClient;

  const [known] = yield* sql`select reading_json as reading from limit_readings
    where owner=${owner} and tool=${tool} and account=${account}`.pipe(Effect.flatMap(decodeKnown));

  if (known && isOutOfOrder(known.reading, reading)) {
    return;
  }

  for (const reset of known ? noticeResets(known.reading, reading) : []) {
    yield* sql`insert into limit_resets ${sql.insert({
      id: randomUUID(),
      owner,
      tool,
      account,
      plan: reset.plan,
      name: reset.name,
      minutes: reset.minutes,
      used_percent: reset.usedPercent,
      kind: reset.kind,
      due_at: DateTime.formatIso(reset.dueAt),
      last_read_at: DateTime.formatIso(reset.lastReadAt),
      noticed_at: DateTime.formatIso(reset.noticedAt),
    })}`;
  }

  yield* sql`insert into limit_readings ${sql.insert({
    owner,
    tool,
    account,
    reading_json: encodeReading(reading),
  })} on conflict (owner,tool,account) do update set reading_json=excluded.reading_json`;
});

export const readResets = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,tool,account,plan,name,minutes,used_percent as "usedPercent",kind,
      due_at as "dueAt",last_read_at as "lastReadAt",noticed_at as "noticedAt"
    from limit_resets where owner=${owner} order by noticed_at desc,id`.pipe(
    Effect.flatMap(decodeResets),
  );
});
