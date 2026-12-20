import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const initial = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    create table machines (
      id text primary key,
      token_hash text not null unique,
      info_json text not null,
      custom_name text,
      discovery_roots_json text not null,
      paired_at text not null,
      last_seen_at text,
      last_discovery_at text,
      last_status_at text,
      root_statuses_json text not null default '[]',
      usage_json text,
      custom_kind text,
      archive_folder text,
      trash_json text not null default '[]',
      t3code_json text
    )
  `;
  yield* sql`
    create table checkouts (
      machine_id text not null references machines (id) on delete cascade,
      path text not null,
      checkout_json text not null,
      primary key (machine_id, path)
    )
  `;
  yield* sql`
    create table settings (
      id integer primary key check (id = 1),
      polling_json text not null,
      integrations_json text,
      auth_json text,
      open_preferences_json text,
      open_project_layout_json text,
      open_project_layout_revision integer not null default 0,
      cleanup_json text
    )
  `;
  yield* sql`
    create table action_batches (
      id text primary key,
      kind text not null,
      scope_json text not null,
      requested_at text not null,
      requested_by_json text,
      finished_at text
    )
  `;
  yield* sql`create index action_batches_requested_at on action_batches (requested_at)`;
  yield* sql`
    create table action_runs (
      id text primary key,
      sequence bigint generated always as identity,
      batch_id text not null references action_batches (id) on delete cascade,
      machine_id text not null,
      machine_name text not null,
      repository_key text not null,
      repository_name text not null,
      path text not null,
      request_json text not null,
      status text not null,
      progress text,
      outcome_json text,
      output_json text not null default '[]',
      started_at text,
      finished_at text
    )
  `;
  yield* sql`create index action_runs_batch on action_runs (batch_id)`;
  yield* sql`create index action_runs_target on action_runs (machine_id, path, finished_at)`;
  yield* sql`
    create table hub_events (
      id bigint generated always as identity primary key,
      at text not null,
      machine_id text,
      event_json text not null,
      actor_json text
    )
  `;
  yield* sql`create index hub_events_at on hub_events (at)`;
  yield* sql`
    create table project_icons (
      machine_id text not null references machines (id) on delete cascade,
      id text not null,
      media_type text not null,
      data bytea not null,
      primary key (machine_id, id)
    )
  `;
  yield* sql`create index project_icons_id on project_icons (id)`;
  yield* sql`
    create table users (
      id text primary key,
      email text not null unique,
      display_name text not null,
      role text not null,
      password_hash text,
      oidc_issuer text,
      oidc_subject text,
      provider_name text,
      provider_picture text,
      created_at text not null,
      last_signed_in_at text,
      tailscale_login text unique,
      preferences_json text,
      project_layout_json text,
      project_layout_revision integer not null default 0
    )
  `;
  yield* sql`create unique index users_oidc on users (oidc_issuer, oidc_subject)`;
  yield* sql`
    create table user_avatars (
      user_id text primary key references users (id) on delete cascade,
      id text not null,
      media_type text not null,
      data bytea not null
    )
  `;
  yield* sql`create index user_avatars_id on user_avatars (id)`;
  yield* sql`
    create table dashboard_sessions (
      token_hash text primary key,
      user_id text not null references users (id) on delete cascade,
      created_at text not null,
      expires_at text not null
    )
  `;
  yield* sql`create index dashboard_sessions_user on dashboard_sessions (user_id)`;
  yield* sql`
    create table provider_icon (
      id integer primary key check (id = 1),
      hash text not null,
      media_type text not null,
      source text not null,
      data bytea not null
    )
  `;
});
