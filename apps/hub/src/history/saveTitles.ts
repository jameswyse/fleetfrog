import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { lockCollectionOwner } from "./lockCollectionOwner.ts";
import { hubSessionId } from "./recordingId.ts";

import type { SessionTitles } from "@fleetfrog/protocol/agent/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const saveTitles = Effect.fnUntraced(function* (
  machine: MachineId,
  { tool, titles }: SessionTitles,
) {
  const sql = yield* SqlClient.SqlClient;
  const sessions = titles.map(({ session }) => hubSessionId(tool, { session, subagent: null }));
  const names = titles.map(({ title }) => title);
  const incoming = sql`unnest(${sessions}::uuid[], ${names}::text[]) as t(session,title)`;
  const changed = sql`h.session=t.session and h.machine=${machine} and h.saved_title is distinct from t.title`;

  const owner = yield* lockCollectionOwner(machine, tool, {
    scope: "history",
    rows: sql`h.session=any(${sessions}::uuid[]) and exists(select 1 from ${incoming} where ${changed})`,
  });

  if (owner === null) {
    return;
  }

  yield* sql`update history_sessions h set saved_title=t.title,read_events=0
    from ${incoming} where h.owner=${owner} and not h.purged and ${changed}`;
});
