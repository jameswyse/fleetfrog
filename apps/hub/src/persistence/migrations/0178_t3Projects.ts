import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const t3Projects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column allows_t3_projects boolean`;
  yield* sql`create table t3_main_repositories (
    owner text not null,
    project_id text not null,
    repository_key text not null,
    primary key (owner, project_id),
    foreign key (owner, project_id) references projects(owner, project_id) on delete cascade
  )`;
});
