import { Option, Schema } from "effect";

import { ExecutorCallId } from "@fleetfrog/protocol/domain/history";

import type { SqlClient } from "effect/sql";

const maxExecutorResultBytes = 512 * 1024;

const toolCalls = Schema.Array(Schema.Unknown).check(Schema.isMaxLength(100));

const decodeResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal("completed"),
      execution: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown, toolCalls }),
        Schema.Struct({
          ok: Schema.Literal(false),
          error: Schema.Struct({
            kind: Schema.String,
            message: Schema.String,
            callLog: Schema.optionalKey(
              Schema.Struct({ reference: ExecutorCallId, note: Schema.String }),
            ),
          }),
          toolCalls,
        }),
      ]),
      unavailableApps: Schema.Array(Schema.Unknown),
    }),
  ),
);

const decodeCall = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    outcome: Schema.Literals(["failure", "interrupted", "awaiting-approval"]),
    reference: ExecutorCallId,
  }),
);

export function executorResult(sql: SqlClient.SqlClient) {
  return sql`case when kind='result' and octet_length(body)<=${maxExecutorResultBytes}
    and strpos(body,'"call_')>0 then body end`;
}

export function executorCalls(body: string) {
  if (Buffer.byteLength(body) > maxExecutorResultBytes || !body.includes('"call_')) {
    return [];
  }

  const end = body.lastIndexOf("}") + 1;

  if (!end || !/^(?:\n\[omitted\])*\s*$/u.test(body.slice(end))) {
    return [];
  }

  const result = decodeResult(
    body.slice(0, end).replace(/^Wall time: \d+\.\d+ seconds\nOutput:\n/u, ""),
  );

  if (Option.isNone(result)) {
    return [];
  }

  const { execution } = result.value;
  const ids = new Set<typeof ExecutorCallId.Type>();

  for (const item of execution.toolCalls) {
    const call = decodeCall(item);

    if (Option.isSome(call)) {
      ids.add(call.value.reference);
    }
  }

  if (!execution.ok && execution.error.callLog) {
    ids.add(execution.error.callLog.reference);
  }

  return [...ids];
}
