import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { lockCollectionOwner } from "./lockCollectionOwner.ts";
import { lockHistory } from "./lockHistory.ts";
import { hubSessionId } from "./recordingId.ts";

import type { SessionTitles } from "@fleetfrog/protocol/agent/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const saveTitles = Effect.fnUntraced(function* (
  machine: MachineId,
  { tool, titles }: SessionTitles,
) {
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* lockCollectionOwner(machine, tool);

  if (owner === null) {
    return;
  }

  const saved = titles.map(({ session, title }) => ({
    session: hubSessionId(tool, { session, subagent: null }),
    title,
  }));

  yield* lockHistory(owner);
  yield* sql`update history_sessions h set saved_title=t.title,read_events=0
    from jsonb_to_recordset(${JSON.stringify(saved)}::jsonb) as t(session uuid,title text)
    where h.owner=${owner} and h.session=t.session and h.machine=${machine} and not h.purged
      and h.saved_title is distinct from t.title`;
});
