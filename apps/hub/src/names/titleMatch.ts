import { hasPhrase } from "../history/searchText.ts";

import type { SqlClient, Statement } from "effect/sql";

const closeEnough = 0.4;

export interface TitleMatch {
  readonly nearly: boolean;
  readonly matches: (title: Statement.Fragment) => Statement.Fragment;
  readonly closestFirst: (title: Statement.Fragment) => Statement.Fragment;
}

interface Typed {
  readonly text: string;
  readonly words: readonly string[];
}

function closestFirst(sql: SqlClient.SqlClient, { text, words: [first = ""] }: Typed) {
  const whole = text.trim().toLowerCase();

  return (title: Statement.Fragment) =>
    sql`lower(${title})=${whole} desc,starts_with(lower(${title}),${whole}) desc,
      starts_with(lower(${title}),${first}) desc`;
}

export const exactMatch = (sql: SqlClient.SqlClient, typed: Typed): TitleMatch => ({
  nearly: false,
  matches: (title) => sql.and(typed.words.map((word) => hasPhrase(sql, title, word))),
  closestFirst: closestFirst(sql, typed),
});

export const nearMatch = (sql: SqlClient.SqlClient, typed: Typed): TitleMatch => ({
  nearly: true,
  matches: (title) =>
    sql.and(
      typed.words.map((word) => sql`public.word_similarity(${word},${title})>=${closeEnough}`),
    ),
  closestFirst: closestFirst(sql, typed),
});
