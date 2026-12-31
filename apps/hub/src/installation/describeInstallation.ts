import { Array, DateTime, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { describeTime } from "./describeTime.ts";

import type { BackupDetails } from "./databaseBackup.ts";

const Totals = Schema.Struct({
  projects: Schema.Int,
  sessions: Schema.Int,
  items: Schema.Int,
});

const Listed = Schema.Struct({ name: Schema.String, detail: Schema.String });

const decodeTotals = Schema.decodeUnknownEffect(Schema.Tuple([Totals]));
const decodeList = Schema.decodeUnknownEffect(Schema.Array(Listed));

const decodeBucket = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ bucket: Schema.String })),
);

const count = (total: number, one: string, many: string) =>
  `${total.toLocaleString("en")} ${total === 1 ? one : many}`;

function age(details: BackupDetails, now: DateTime.Utc) {
  const minutes = Math.round(Duration.toMinutes(DateTime.distance(details.takenAt, now)));

  if (minutes < 1) {
    return "less than a minute";
  }

  if (minutes < 90) {
    return count(minutes, "minute", "minutes");
  }

  const hours = Math.round(minutes / 60);

  return hours < 48 ? count(hours, "hour", "hours") : count(Math.round(hours / 24), "day", "days");
}

function list(heading: string, entries: ReadonlyArray<typeof Listed.Type>) {
  const width = Math.max(0, ...entries.map(({ name }) => name.length));

  return [
    heading,
    ...(entries.length === 0
      ? ["  None"]
      : entries.map(({ name, detail }) => `  ${name.padEnd(width)}  ${detail}`.trimEnd())),
  ].join("\n");
}

export const describeInstallation = Effect.fnUntraced(function* (details: BackupDetails) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;

  const [totals] = yield* sql`select
      (select count(*) from projects where saved is not null)::int as projects,
      (select count(*) from history_sessions where not purged)::int as sessions,
      (select count(*) from library_items i cross join lateral (select to_jsonb(i) as row) r
        where i.trashed_at is null and coalesce(row->>'is_folder','false')='false'
          and coalesce(row->>'released','false')='false')::int as items`.pipe(
    Effect.flatMap(decodeTotals),
  );

  const people = yield* sql`select email as name, concat_ws(', ', role,
      case when password_hash is not null then 'password' end,
      case when oidc_subject is not null then 'provider' end,
      case when tailscale_login is not null then 'Tailscale' end) as detail
    from users order by email`.pipe(Effect.flatMap(decodeList));

  const machines = yield* sql`select coalesce(custom_name, info_json::json->>'hostname') as name,
      'last seen ' || coalesce(left(last_seen_at, 10), 'never') as detail
    from machines order by name`.pipe(Effect.flatMap(decodeList));

  const clients = yield* sql`select coalesce(g.label, 'Unnamed client') as name,
      concat_ws(', ', u.email,
        case g.access when 'edit' then 'can edit ' else 'can read ' end
          || case cardinality(g.project_ids) when 1 then '1 project'
            else coalesce(cardinality(g.project_ids)::text, 'all') || ' projects' end,
        case when g.history_read then 'can read sessions' end) as detail
    from project_grants g left join users u on u.id=g.owner order by name`.pipe(
    Effect.flatMap(decodeList),
  );

  const [backups] = yield* sql`select stored->>'bucket' as bucket
    from (select (to_jsonb(s)->>'backup_json')::jsonb as stored from settings s where id=1) s
    where stored is not null`.pipe(Effect.flatMap(decodeBucket));

  const folder =
    yield* sql`select 1 from settings s where id=1 and to_jsonb(s)->>'backup_folder_json' is not null`;

  return Array.make(
    `Restored the backup from ${describeTime(details.takenAt)}, ${age(details, now)} ago, with ${count(totals.projects, "project", "projects")}, ${count(totals.sessions, "session", "sessions")} and ${count(totals.items, "Library item", "Library items")}.`,
    list("People (Settings › Users)", people),
    list("Machines (Fleet)", machines),
    list("Clients (each person removes their own in Settings › Clients)", clients),
    "If the original hub kept running after that, compare these lists with what you've removed or restricted since. If someone or something has access again that shouldn't, or a password has changed, make the hub private before you start it. https://github.com/jameswyse/fleetfrog/blob/main/docs/backups.md#restore says how. Sessions deleted since then can also return, including from your machines, so delete them again.",
    ...(backups
      ? [
          `This installation backs up to the bucket ${backups.bucket} from the moment it starts. If it's only a copy, turn that off in Settings › Backups. It never deletes the backups that are already there, so delete them yourself when you no longer need them.`,
        ]
      : []),
    ...(folder.length
      ? [
          "Folder backups resume with the original drive mounted at /backups. Earlier copies stay there. For a separate installation, turn off the folder in Settings › Backups.",
        ]
      : []),
    "Start the hub with docker compose up -d --wait. Everyone has to sign in again.",
  ).join("\n\n");
});
