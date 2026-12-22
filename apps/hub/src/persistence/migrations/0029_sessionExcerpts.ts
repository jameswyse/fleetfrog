import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionExcerpts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const ended = (column: "title" | "reply") => {
    const text = sql(column);

    return sql`${text}=case when char_length(${text})=180
      then regexp_replace(left(${text},179),'\\s\\S{0,30}$','')||'…' else ${text} end`;
  };

  yield* sql`update history_sessions set ${ended("title")},${ended("reply")}
    where char_length(title)=180 or char_length(reply)=180`;
});
