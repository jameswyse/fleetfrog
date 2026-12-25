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

const fileHeading = String.raw`^\*\*\* (?:Add|Delete|Update) File: ([^\r\n]+)`;

function callInput(sql: SqlClient.SqlClient) {
  return sql`(select case when octet_length(e.body)<=1048576 and pg_input_is_valid(e.body,'jsonb')
    then case when jsonb_typeof(e.body::jsonb)='object' then e.body::jsonb end end as input offset 0)`;
}

export function mainArgument(sql: SqlClient.SqlClient) {
  return sql`(select coalesce((
        select value from unnest(${summaryArguments}::text[]) with ordinality listed(name,position)
        cross join lateral (select case jsonb_typeof(input->name)
          when 'string' then input->>name
          when 'array' then (select string_agg(word,' ') from jsonb_array_elements_text(input->name) word)
          end as value) argument
        where value ~ '[^[:space:]]' order by position limit 1
      ),e.body)
    from ${callInput(sql)} arguments)`;
}

function patchedFiles(sql: SqlClient.SqlClient) {
  return sql`(select paths[1] || case when cardinality(paths)>1
        then ' and ' || cardinality(paths)-1 || ' more' else '' end
    from (select array_agg(path order by place) as paths
      from (select heading[1] as path,min(place) as place
        from ${callInput(sql)} arguments
        cross join lateral regexp_matches(
          coalesce((select string_agg(value,chr(10)) from jsonb_each_text(input)),e.body),
          ${fileHeading},'gn') with ordinality found(heading,place)
        group by heading[1]) files) named)`;
}

export function callSummary(sql: SqlClient.SqlClient) {
  return sql`left(coalesce(
    case when e.details::json->>'name' ~* 'apply_?patch$' then ${patchedFiles(sql)} end,
    btrim(regexp_replace(left(${mainArgument(sql)},4096),'[[:space:]]+',' ','g'))
  ),${summaryLength}::integer)`;
}
