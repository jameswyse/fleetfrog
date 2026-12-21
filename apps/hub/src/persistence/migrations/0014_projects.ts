import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const projectRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table projects (
    owner text not null references users(id) on delete cascade,
    project_id text not null,
    saved text,
    pending text,
    attempt uuid,
    primary key (owner, project_id),
    check (saved is not null or pending is not null),
    check ((pending is null) = (attempt is null))
  )`;
  yield* sql`alter table project_appearance add constraint appearance_project
    foreign key (owner, project_id) references projects on delete cascade not valid`;
  yield* sql`alter table project_installation add column seeded boolean not null default true`;
  yield* sql`update project_installation set seeded=false`;
});
