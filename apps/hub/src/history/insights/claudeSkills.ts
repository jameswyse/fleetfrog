import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { isoTime } from "../sessionHeader.ts";
import { readTime } from "../sessionSummary.ts";
import { validSkill } from "./skillFiles.ts";

import type { StaleSession } from "../catchUpSessions.ts";

const measurements = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      key: Schema.String,
      event: Schema.NullOr(Schema.Int),
      at: Schema.NullOr(Schema.String),
      command: Schema.NullOr(Schema.String),
      prompt: Schema.NullOr(Schema.String),
      characters: Schema.Int,
      notice: Schema.Boolean,
      reattached: Schema.NullOr(Schema.String),
    }),
  ),
);

const slashCommand =
  /^<command-message>([^<]+)<\/command-message>\s*<command-name>\/\1<\/command-name>/;

export const claudeSkills = Effect.fnUntraced(function* (
  { owner, session }: StaleSession,
  modelForSetup: (ordinal: number) => string | null,
) {
  const sql = yield* SqlClient.SqlClient;

  const rows =
    yield* sql`select a.key,a.event,coalesce(${isoTime(sql, sql`a.at`)}, e.details::json->>'at') as at,
      case when e.kind='user' then a.details->>'command' end as command,
      case when e.kind='user' then left(e.body,1024) end as prompt,
      (a.details->>'characters')::int as characters, a.details ? 'notice' as notice,
      a.details->>'reattached' as reattached
    from history_activity a join history_sessions s using(owner,session)
    left join history_events e on e.owner=a.owner and e.session=a.session and e.ordinal=a.event
    where a.owner=${owner} and a.session=${session} and a.source='log' and a.kind='skill'
      and a.reader>0 and (a.event is null or e.ordinal<s.events)`.pipe(
      Effect.flatMap(measurements),
    );

  const calls = new Map<string, { characters: number; complete: boolean; excerpt: boolean }>();
  const additions = [];
  const seen = new Set<number>();

  for (const { key, event, at, command, prompt, characters, notice, reattached } of rows) {
    if (event === null) {
      if (reattached === null) {
        calls.set(key, { characters, complete: !notice, excerpt: notice });
      }

      continue;
    }

    const time = readTime(at);
    const skill = reattached ?? command ?? (prompt && slashCommand.exec(prompt)?.[1]);

    if (!time || !skill || !validSkill.test(skill)) {
      continue;
    }

    if (!reattached) {
      if (seen.has(event)) {
        continue;
      }

      seen.add(event);
    }

    additions.push({
      ordinal: event,
      at: time,
      skill,
      characters,
      complete: reattached === null,
      excerpt: false,
      attachment: reattached ? key : "",
      identity: createHash("md5")
        .update(JSON.stringify(["claude-code", "skill", key]))
        .digest("hex"),
      model: modelForSetup(event),
      linkable: reattached === null,
    });
  }

  return { calls, additions };
});
