import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

export type StoredColumns = Readonly<Record<string, ReadonlyArray<unknown>>>;

type ColumnSchemas = Readonly<Record<string, Schema.Codec<unknown, string | null>>>;

const storedAgain = (schema: Schema.Codec<unknown, string | null>, sample: unknown) => {
  const column = Schema.encodeSync(schema)(Schema.decodeSync(schema)(JSON.stringify(sample)));

  return column === null ? null : (JSON.parse(column) as unknown);
};

export const storedCopy = (stored: StoredColumns, columns: ColumnSchemas) =>
  Object.fromEntries(
    Object.entries(columns).map(([column, schema]) => [
      column,
      (stored[column] ?? []).map((sample) => storedAgain(schema, sample)),
    ]),
  );

export const sampledColumns = (stored: StoredColumns) =>
  Object.entries(stored)
    .filter(([, samples]) => samples.length > 0)
    .map(([column]) => column)
    .toSorted();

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
