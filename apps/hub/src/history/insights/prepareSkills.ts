import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { activityFormats } from "../activity/activityFormats.ts";
import { readTime } from "../sessionSummary.ts";
import { claudeSkills } from "./claudeSkills.ts";
import { confirmedScriptReads } from "./codexSkills.ts";
import { returnedText, setupSkills } from "./skillReads.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { StaleSession } from "../catchUpSessions.ts";
import type { skillReads } from "./skillReads.ts";

interface Call {
  readonly call: string;
  readonly ordinal: number;
  readonly at: string;
  readonly model: string | null;
  readonly identity: string | null;
  readonly tool: string;
  readonly result: number;
  readonly shortened: boolean;
  readonly reads: ReturnType<typeof skillReads>;
}

const setupKinds: Partial<Record<HistoryTool, string>> = {
  pi: "user",
  "kimi-code": "developer",
  opencode: "developer",
  deepseek: "context",
};

const decodeEvents = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      at: Schema.NullOr(Schema.String),
      model: Schema.NullOr(Schema.String),
      body: Schema.String,
      length: Schema.Int,
    }),
  ),
);

function sizeOf(text: string | null, full: boolean, shortened = false) {
  const content = text?.replace(
    /\[omitted\]|\[redacted\]|^Warning: truncated output[^\n]*\n*|…\d+ (?:tokens|chars) truncated…/gm,
    "",
  );

  const captured = !shortened && Boolean(content) && content === text;

  return {
    characters: content ? Array.from(content).length : null,
    complete: captured && full,
    excerpt: captured && !full,
  };
}

export const prepareSkills = Effect.fnUntraced(function* (
  { owner, session }: StaleSession,
  { agent, covered }: { agent: HistoryTool; covered: number },
  modelForSetup: (ordinal: number) => string | null,
  calls: readonly Call[],
) {
  const sql = yield* SqlClient.SqlClient;
  const kind = setupKinds[agent];

  const claude =
    agent === "claude-code" ? yield* claudeSkills({ owner, session }, modelForSetup) : null;

  if (!kind && calls.length === 0 && !claude?.additions.length) {
    return [];
  }

  const byResult = new Map(calls.map((call) => [call.result, call]));
  const limit = 131072;

  const events =
    yield* sql`select e.ordinal, e.details::json->>'at' as at, e.details::json->>'model' as model,
      left(e.body,${limit}::int) as body, length(e.body) as length
    from history_events e join history_sessions s using(owner,session)
    where e.owner=${owner} and e.session=${session} and e.ordinal<s.events
      and (e.ordinal=any(${[...byResult.keys()]}::int[]) ${kind ? sql`or (e.kind=${kind} and left(e.body,200) ~ '^(<skill|User activated the skill |Skill tool loaded instructions)')` : sql``})`.pipe(
      Effect.flatMap(decodeEvents),
    );

  const loads = events.flatMap(({ ordinal, at, model, body, length }) => {
    const call = byResult.get(ordinal);

    if (call) {
      const characters =
        call.tool === "Skill"
          ? claude?.calls.get(createHash("sha256").update(call.call).digest("hex"))
          : undefined;

      const output = length <= limit ? returnedText(agent, call.tool, body) : null;

      const reads =
        call.tool === "exec"
          ? confirmedScriptReads(call.reads, output ?? "")
          : call.reads.map(({ skill, complete, measured }) => ({
              skill,
              complete,
              shortened: false,
              text: measured ? output : null,
            }));

      return reads.map(({ skill, complete, text, shortened }) => ({
        ordinal: call.ordinal,
        at: call.at,
        model: call.model,
        identity: call.identity,
        linkable: true,
        attachment: "",
        skill,
        ...(characters === undefined
          ? sizeOf(text, complete, call.shortened || shortened)
          : { characters, complete: true, excerpt: false }),
      }));
    }

    const time = readTime(at);

    if (length > limit || !time) {
      return [];
    }

    return setupSkills(agent, body).map(({ skill, text }) => ({
      ordinal,
      at: time,
      model: model ?? modelForSetup(ordinal),
      skill,
      linkable: kind !== "context",
      attachment: "",
      identity: createHash("md5")
        .update(JSON.stringify([agent, "setup", time, skill, text]))
        .digest("hex"),
      ...sizeOf(text, true),
    }));
  });

  for (const addition of claude?.additions ?? []) {
    loads.push(addition);
  }

  if (loads.length === 0) {
    return [];
  }

  const markers = yield* sql`select ordinal from history_events
      where owner=${owner} and session=${session} and kind='compaction'
    union select event from history_activity where owner=${owner} and session=${session}
      and kind='compaction' and source='log' and reader>0 and event is not null
    order by ordinal`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ ordinal: Schema.Int }))),
    ),
  );

  let boundary = 0;
  const previous = new Map<string, number>();

  return loads
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .map((load) => {
      while ((markers[boundary]?.ordinal ?? Infinity) < load.ordinal) {
        boundary++;
      }

      if (load.attachment) {
        return { ...load, repeat: null };
      }

      const last = previous.get(load.skill);
      previous.set(load.skill, boundary);

      const known =
        activityFormats[agent].recordsCompactions && (agent !== "codex" || load.ordinal < covered);

      const repeated = known ? "again" : "unknown";
      const repeat = last === undefined ? null : last !== boundary ? "compacted" : repeated;

      return { ...load, repeat };
    });
});

export const saveSkills = Effect.fnUntraced(function* (
  { owner, session }: StaleSession,
  loads: Effect.Success<ReturnType<typeof prepareSkills>>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`delete from history_skill_loads where owner=${owner} and session=${session}`;

  if (loads.length > 0) {
    yield* sql`insert into history_skill_loads(owner,session,ordinal,identity,at,model,skill,characters,complete,repeat,linkable,attachment,excerpt)
      select ${owner},${session}::uuid,l.* from jsonb_to_recordset(${JSON.stringify(loads)}::jsonb)
        l(ordinal int,identity uuid,at timestamptz,model text,skill text,characters int,complete boolean,repeat text,linkable boolean,attachment text,excerpt boolean)`;
  }
});
