import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId, Usage } from "@fleetfrog/protocol/domain/history";

import { recordedResponses, heldResponses, responseKeys } from "../../usage/usageCounter.ts";
import { readEarlierCopies } from "../copies/conversationCopies.ts";
import { openSession } from "../openSession.ts";
import { promptEvents } from "../usageFormats.ts";
import { readableBy } from "../visibleHistory.ts";
import { eventTime } from "./eventTime.ts";
import { copiedRuns, ownRuns, placeRuns, runDuring, startedDuring } from "./placeRuns.ts";
import { readSinglePromptUsage } from "./readSinglePromptUsage.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { HeldResponse } from "../../usage/usageCounter.ts";
import type { HistoryReader } from "../visibleHistory.ts";
import type { FamilySession, PromptEvent, Run } from "./placeRuns.ts";

const decodeFamily = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      session: SessionId,
      parent: Schema.NullOr(SessionId),
      title: Schema.NullOr(Schema.String),
      events: Schema.Int,
      counted: Schema.Boolean,
      codexFork: Schema.Boolean,
      startedAt: Schema.NullOr(Schema.Finite),
      activeAt: Schema.NullOr(Schema.Finite),
    }),
  ),
);

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ session: SessionId, ordinal: Schema.Int, at: Schema.NullOr(Schema.String) }),
  ),
);

const decodeReports = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      ordinal: Schema.Int,
      details: Schema.fromJsonString(Usage),
    }),
  ),
);

const decodeShared = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, key: Schema.String })),
);

interface RecordedAt {
  readonly session: typeof SessionId.Type;
  readonly ordinal: number;
}

interface RecordedResponse extends HeldResponse, RecordedAt {
  readonly ordinals: readonly number[];
  readonly reply: string;
}

export interface PlacedResponse extends RecordedResponse {
  readonly run: Run;
}

const readFamily = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
  earlierCopies: ReadonlyArray<typeof SessionId.Type>,
) {
  const sql = yield* SqlClient.SqlClient;

  const milliseconds = (time: string) =>
    sql`(extract(epoch from ${sql(time)})*1000)::double precision`;

  return yield* sql`with recursive family as (
      select unnest(${[session, ...earlierCopies]}::uuid[]) as session
      union
      select s.session from retained_history_sessions s join family f on s.parent=f.session
      where ${readableBy(sql, reader, "s")}
    )
    select s.session,s.parent,s.title,s.events,s.counted,
      (s.tool='codex' and exists(
        select 1 from history_sessions h where h.owner=s.owner and h.session=s.session and h.fork_of is not null
      )) as "codexFork",
      ${milliseconds("started_at")} as "startedAt",${milliseconds("active_at")} as "activeAt"
    from family f join retained_history_sessions s on s.owner=${reader.owner} and s.session=f.session
    order by s.session<>${session},s.started_at nulls last,s.session`.pipe(
    Effect.flatMap(decodeFamily),
  );
});

const readPrompts = Effect.fnUntraced(function* (owner: UserId, family: readonly FamilySession[]) {
  const sql = yield* SqlClient.SqlClient;

  const prompts = yield* sql`select e.session,e.ordinal,e.details::json->>'at' as at
    from history_events e where e.owner=${owner} and e.prompt
      and e.session=any(${family.map(({ session }) => session)}::uuid[])
    order by e.session,e.ordinal`.pipe(Effect.flatMap(decodePrompts));

  return prompts.map((prompt): PromptEvent => ({ ...prompt, at: eventTime(prompt.at) }));
});

function replyName({ claude, response = claude, request }: Usage, ordinal: number) {
  return response ? JSON.stringify([response.message, request]) : String(ordinal);
}

const readResponses = Effect.fnUntraced(function* (
  owner: UserId,
  family: readonly FamilySession[],
  within: ReturnType<typeof runDuring> | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const claude = sql`e.details::json->'claude'`;
  const message = sql`coalesce(${claude}->>'message',e.details::json->>'request')`;
  const inside = within && sql`e.ordinal>=${within.from} and e.ordinal<${within.to}`;

  const needed = within
    ? sql`and (e.session<>${within.session} or ${claude} is null or ${inside}
        or ${message} in (
          select ${message} from history_events e
          where e.owner=${owner} and e.session=${within.session} and e.kind='usage' and ${inside}
        ))`
    : sql``;

  const reports = yield* sql`select e.session,e.ordinal,e.details
    from ${promptEvents(sql)}
    where e.owner=${owner} and e.session=any(${family.map(({ session }) => session)}::uuid[])
      and e.kind='usage' and e.ordinal<s.events ${needed}
    order by e.session,e.ordinal`.pipe(Effect.flatMap(decodeReports));

  const counted = yield* recordedResponses(owner, reports);
  const responses: RecordedResponse[] = [];
  const unusable: RecordedAt[] = [];

  for (const [session, recorded] of Map.groupBy(reports, (report) => report.session)) {
    const local = counted.get(session);

    if (!local) {
      continue;
    }

    const reported = heldResponses(session, local);

    const at = (indexes: readonly number[]) => indexes.flatMap((index) => recorded[index] ?? []);

    for (const response of reported.held) {
      const [first, ...rest] = at(response.reports);

      if (first) {
        responses.push({
          ...response,
          session,
          ordinal: first.ordinal,
          ordinals: [first, ...rest].map(({ ordinal }) => ordinal),
          reply: replyName(first.details, first.ordinal),
        });
      }
    }

    unusable.push(...at(reported.unusable));
  }

  return { responses, unusable };
});

const readCopiedParts = Effect.fnUntraced(function* (
  owner: UserId,
  subagents: readonly FamilySession[],
  responses: readonly RecordedResponse[],
) {
  const sql = yield* SqlClient.SqlClient;

  const shared = yield* sql`select r.session,r.key
    from history_sessions s join history_responses r using(owner,session)
    join history_responses p on p.owner=r.owner and p.key=r.key and p.session=s.parent and not p.progress
    where s.owner=${owner}
      and s.session=any(${subagents.map(({ session }) => session)}::uuid[])`.pipe(
    Effect.flatMap(decodeShared),
  );

  const copied = new Set(shared.map(({ session, key }) => session + key));

  return new Map(
    responses.flatMap((response) =>
      responseKeys(response).some((key) => copied.has(response.session + key))
        ? [
            [
              response.session,
              {
                session: response.session,
                ordinal: Math.max(...response.ordinals),
                at: eventTime(response.at),
              },
            ] as const,
          ]
        : [],
    ),
  );
});

function runHolding<Placed extends Pick<Run, "from">>(runs: readonly Placed[], ordinal: number) {
  let first = 0;
  let last = runs.length - 1;

  while (first < last) {
    const middle = Math.ceil((first + last) / 2);

    if ((runs[middle]?.from ?? Infinity) <= ordinal) {
      first = middle;
    } else {
      last = middle - 1;
    }
  }

  return runs[first];
}

export const placeFamily = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
  during?: number,
) {
  const { numbering, machine } = yield* openSession(reader, session);
  const earlierCopies = yield* readEarlierCopies(reader, session);
  const [root, ...others] = yield* readFamily(reader, session, earlierCopies);
  const isCopy = (id: string | null) => earlierCopies.some((copy) => copy === id);
  const copies = others.filter((other) => isCopy(other.session));

  const prompts = yield* readPrompts(reader.owner, [root, ...others]);
  const promptsOf = Map.groupBy(prompts, (prompt) => prompt.session);

  const runsFor = (member: FamilySession) =>
    ownRuns(member, promptsOf.get(member.session) ?? [], undefined);

  const latest = runsFor(root);
  const promptRuns = Array.map(latest, (run): Run => ({ ...run, host: null, copyDelay: 0 }));
  const sources = new Map([[session, latest]]);
  const runsOfCopy = new Map<typeof SessionId.Type, ReturnType<typeof copiedRuns>>();

  for (const copy of copies) {
    const runs = runsFor(copy);
    const byPosition = (root.codexFork || copy.codexFork) && runs.length === latest.length;
    sources.set(copy.session, byPosition ? runs : latest);
    runsOfCopy.set(copy.session, copiedRuns(runs, promptRuns, byPosition ? "position" : "time"));
  }

  const descendants = others.filter((other) => !isCopy(other.session));
  const chosen = during === undefined ? null : runDuring(promptRuns, during);
  const subagents = chosen ? startedDuring(chosen, sources, descendants) : descendants;
  const family = [root, ...subagents];

  const summaries = chosen ? [] : yield* readSinglePromptUsage(reader.owner, subagents, promptsOf);
  const summarized = new Set(summaries.map((summary) => summary.session));
  const detailed = subagents.filter((member) => !summarized.has(member.session));

  const { responses, unusable } = yield* readResponses(
    reader.owner,
    [root, ...detailed, ...copies],
    chosen,
  );

  const started = placeRuns(
    promptRuns,
    sources,
    subagents,
    promptsOf,
    yield* readCopiedParts(reader.owner, detailed, responses),
  );

  const runs = [...promptRuns, ...started];
  const runsOf = Map.groupBy(runs, (run) => run.session);

  const runOf = ({ session: recording, ordinal }: RecordedAt) => {
    const copied = runsOfCopy.get(recording);

    return copied
      ? runHolding(copied, ordinal)?.run
      : runHolding(runsOf.get(recording) ?? [], ordinal);
  };

  const placedResponses = responses.flatMap((response): PlacedResponse[] => {
    const run = runOf(response);

    if (!run) {
      return [];
    }

    return isCopy(response.session)
      ? [{ ...response, run, ordinal: run.from, ordinals: [] }]
      : [{ ...response, run }];
  });

  const uncounted = new Set(
    [...family, ...copies].flatMap((member) =>
      member.counted ? [] : [isCopy(member.session) ? session : member.session],
    ),
  );

  const unreadable = new Set(unusable.flatMap((report) => runOf(report) ?? []));

  const summarizedRuns = new Map(
    summaries.flatMap(({ session: id, ...total }) => {
      const run = runsOf.get(id)?.at(-1);

      return run ? [[run, total] as const] : [];
    }),
  );

  return {
    numbering,
    machine,
    prompts: promptRuns,
    runs,
    responses: placedResponses,
    summarizedRuns,
    reported: new Set([
      ...placedResponses.map(({ run }) => run),
      ...unreadable,
      ...summarizedRuns.keys(),
    ]),
    titles: new Map(family.map((member) => [member.session, member.title])),
    isSettled: (run: Run) => !uncounted.has(run.session) && !unreadable.has(run),
  };
});
