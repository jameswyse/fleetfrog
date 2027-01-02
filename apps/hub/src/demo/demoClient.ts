import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { DemoVisitor } from "./demoVisitor.ts";
import { uuidFrom } from "./demoWorld.ts";

export const demoClientId = uuidFrom("demo client");
export const demoClientName = "Claude Code";

export const seedClient = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;

  const now = yield* DateTime.now;

  yield* sql`insert into project_grants ${sql.insert({
    id: demoClientId,
    owner,
    token_hash: uuidFrom("demo client token", owner),
    access: "edit",
    label: demoClientName,
    history_read: true,
    skills_edit: true,
    resource: "demo",
    signed_in_through: "localhost",
    signed_in_at: DateTime.formatIso(DateTime.subtract(now, { days: 21 })),
    last_used_at: DateTime.formatIso(DateTime.subtract(now, { minutes: 12 })),
  })}`;
});
