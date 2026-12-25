import { hasPhrase } from "../history/searchText.ts";

import type { SqlClient, Statement } from "effect/sql";

const closeEnough = 0.4;

export interface TitleMatch {
  readonly nearly: boolean;
  readonly matches: (title: Statement.Fragment) => Statement.Fragment;
  readonly begins: (title: Statement.Fragment) => Statement.Fragment;
}

function begins(sql: SqlClient.SqlClient, words: readonly string[]) {
  const [first = ""] = words;

  return (title: Statement.Fragment) => sql`starts_with(lower(${title}),${first})`;
}

export const exactMatch = (sql: SqlClient.SqlClient, words: readonly string[]): TitleMatch => ({
  nearly: false,
  matches: (title) => sql.and(words.map((word) => hasPhrase(sql, title, word))),
  begins: begins(sql, words),
});

export const nearMatch = (sql: SqlClient.SqlClient, words: readonly string[]): TitleMatch => ({
  nearly: true,
  matches: (title) =>
    sql.and(words.map((word) => sql`public.word_similarity(${word},${title})>=${closeEnough}`)),
  begins: begins(sql, words),
});
