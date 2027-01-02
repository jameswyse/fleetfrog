import { Effect, Exit, Schema } from "effect";
import { SqlClient } from "effect/sql";

export type StoredColumns = Readonly<Record<string, ReadonlyArray<unknown>>>;

export const undecodable = (
  stored: StoredColumns,
  columns: Readonly<Record<string, Schema.Codec<unknown, string | null>>>,
) =>
  Object.entries(stored).flatMap(([column, samples]) => {
    const schema = columns[column];

    return samples.flatMap((sample, index) =>
      schema !== undefined && Exit.isSuccess(Schema.decodeExit(schema)(JSON.stringify(sample)))
        ? []
        : [`${column}[${index}]`],
    );
  });

const decodeNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ column: Schema.String })),
);

export const jsonColumns = Effect.fnUntraced(function* (table: string) {
  const sql = yield* SqlClient.SqlClient;

  const columns = yield* sql`select column_name as column from information_schema.columns
    where table_schema=current_schema() and table_name=${table} and column_name like '%\\_json'
    order by column_name`.pipe(Effect.flatMap(decodeNames));

  return columns.map(({ column }) => column);
});
