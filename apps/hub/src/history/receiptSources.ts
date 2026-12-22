import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibrarySaveReceipt } from "@fleetfrog/protocol/library/libraryItem";
import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { checkHistoryAccess } from "./manageHistory.ts";
import { readableBy } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { Event } from "@fleetfrog/protocol/domain/history";

const decodeReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([RecordReceipt, LibrarySaveReceipt])),
  { onExcessProperty: "error" },
);

export function receiptKeys(event: Event) {
  if (event.kind !== "result" || !/"(?:Recorded|SavingToLibrary)"/u.test(event.body)) {
    return null;
  }

  const keys = [];

  for (const [json] of event.body.matchAll(/\{[^{}]{1,1024}\}/gu)) {
    const receipt = decodeReceipt(json);

    if (Option.isNone(receipt)) {
      continue;
    }

    if (receipt.value.status === "SavingToLibrary") {
      keys.push(`library:${receipt.value.item}:${receipt.value.save}`);
    } else if (receipt.value.status === "Recorded") {
      const { projectId, commandId, recordId } = receipt.value;
      keys.push(`${projectId}:${commandId}:${recordId}`);
    }
  }

  return keys.length ? keys : null;
}

interface Receipt {
  readonly owner: Statement.Fragment;
  readonly key: Statement.Fragment;
  readonly at: Statement.Fragment;
}

export const receiptSource = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  receipt: Receipt,
) {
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
      where e.owner=${receipt.owner} and e.ordinal<h.events
        and e.record_receipts @> array[${receipt.key}]
        and (h.fork_seen_at is null or ${receipt.at}>h.fork_seen_at)
      having count(distinct e.session)=1
    ))`;
});
