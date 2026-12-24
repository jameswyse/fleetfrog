import type { SqlClient } from "effect/sql";

const summaryLength = 160;

const summaryArguments = [
  "command",
  "cmd",
  "file_path",
  "notebook_path",
  "pattern",
  "query",
  "url",
  "path",
  "description",
];

export function mainArgument(sql: SqlClient.SqlClient) {
  return sql`(select coalesce((
        select value from unnest(${summaryArguments}::text[]) with ordinality listed(name,position)
        cross join lateral (select case jsonb_typeof(input->name)
          when 'string' then input->>name
          when 'array' then (select string_agg(word,' ') from jsonb_array_elements_text(input->name) word)
          end as value) argument
        where value ~ '[^[:space:]]' order by position limit 1
      ),e.body)
    from (select case when octet_length(e.body)<=1048576 and pg_input_is_valid(e.body,'jsonb')
      then case when jsonb_typeof(e.body::jsonb)='object' then e.body::jsonb end end as input offset 0) arguments)`;
}

export function callSummary(sql: SqlClient.SqlClient) {
  return sql`left(btrim(regexp_replace(left(${mainArgument(sql)},4096),'[[:space:]]+',' ','g')),
    ${summaryLength}::integer)`;
}
