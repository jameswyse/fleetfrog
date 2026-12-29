import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const alertsTurnedOff = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table alerts_turned_off (
    condition text not null,
    subject text not null,
    title text,
    machine_id text references machines(id) on delete cascade
  )`;
  yield* sql`create unique index alerts_turned_off_once on alerts_turned_off(condition, md5(subject))`;
});
