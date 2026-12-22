import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { checkHistoryAccess } from "./manageHistory.ts";
import { readableBy } from "./visibleHistory.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { Event } from "@fleetfrog/protocol/domain/history";

const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(RecordReceipt), {
  onExcessProperty: "error",
});

export function recordReceiptKeys(event: Event) {
  if (event.kind !== "result" || !event.body.includes('"Recorded"')) {
    return null;
  }

  const keys = [];

  for (const [json] of event.body.matchAll(/\{[^{}]{1,1024}\}/gu)) {
    const receipt = decodeReceipt(json);

    if (Option.isSome(receipt) && receipt.value.status === "Recorded") {
      const { projectId, commandId, recordId } = receipt.value;
      keys.push(`${projectId}:${commandId}:${recordId}`);
    }
  }

  return keys.length ? keys : null;
}

export const recordSource = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const sql = yield* SqlClient.SqlClient;

  const projects = yield* caller.history.pipe(
    Effect.tap(() => checkHistoryAccess()),
    Effect.catchTag("Denied", () => Effect.succeed(null)),
  );

  if (!projects) {
    return sql`null`;
  }

  const visible = readableBy(sql, { owner: caller.owner, projects }, "s");

  return sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,'machine',s.machine)
    from retained_history_sessions s
    where ${visible} and s.session=(
      select any_value(e.session)
      from history_events e join history_sessions h using(owner,session)
      where e.owner=r.owner and e.ordinal<h.events
        and e.record_receipts @> array[r.project_id||':'||r.command_id||':'||r.record_id]
        and (h.fork_seen_at is null or r.recorded_at>h.fork_seen_at)
      having count(distinct e.session)=1
    ))`;
});
