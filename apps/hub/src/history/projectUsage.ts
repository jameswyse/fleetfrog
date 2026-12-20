import { Effect, Order, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { ProjectUsage, SessionId, SessionPage, Usage } from "@fleetfrog/protocol/domain/history";

import { reconcileUsage, usageVersion } from "./events.ts";

import type { ModelUsage } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const Summary = Schema.Struct({
  reported: SessionPage.fields.reported,
  usage: SessionPage.fields.usage,
  byModel: Schema.Array(Schema.Struct({ model: Usage.fields.model, input: Count, output: Count })),
});

const decodeRows = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      project: ProjectUsage.fields.project,
      session: SessionId,
      events: SessionPage.fields.session.fields.events,
      incomplete: Schema.Boolean,
      summary: Schema.NullOr(Summary),
      observations: Schema.NullOr(Schema.Array(Usage)),
    }),
  ),
);

interface PendingSummary {
  readonly session: typeof SessionId.Type;
  readonly events: number;
  readonly summary: typeof Summary.Type;
}

const eventsPerGroup = 128;
const maxSummariesPerRead = 10_000;

const saveSummaries = Effect.fnUntraced(function* (
  owner: UserId,
  updates: readonly PendingSummary[],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`with current_sessions as (
    select s.session,u.summary from history_sessions s
    join jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) u(session uuid,events integer,summary jsonb)
      on s.session=u.session and s.events=u.events
    where s.owner=${owner} and not s.purged
      and s.usage_summary->>'version' is distinct from ${usageVersion}
    for update of s skip locked
  )
  update history_sessions s set usage_summary=c.summary || jsonb_build_object('version',${usageVersion}::text)
    from current_sessions c where s.owner=${owner} and s.session=c.session`;
});

function addKnown(left: number | null, right: number | null) {
  if (left === null) {
    return null;
  }

  const sum = left + (right ?? 0);

  return Number.isSafeInteger(sum) ? sum : null;
}

function compareModels(left: ModelUsage, right: ModelUsage) {
  if (left.model === null || right.model === null) {
    return Number(left.model === null) - Number(right.model === null);
  }

  return Order.String(left.model, right.model);
}

export const projectUsage = Effect.fnUntraced(function* (owner: UserId, projectId?: string) {
  const sql = yield* SqlClient.SqlClient;

  const projects = new Map<
    string,
    Omit<ProjectUsage, "byModel"> & {
      byModel: Map<ModelUsage["model"], ModelUsage>;
    }
  >();

  const updates: PendingSummary[] = [];

  yield* sql`with sessions as (
    select owner,project,session,events,events<target as incomplete,
      case when usage_summary->>'version'=${usageVersion} then usage_summary end as summary
    from history_sessions
    where owner=${owner} and not purged ${projectId ? sql`and project=${projectId}` : sql``}
  )
  select project,session,events,incomplete,summary,null as observations,null as part
    from sessions where summary is not null
  union all
  select s.project,s.session,s.events,s.incomplete,null,e.observations,e.part
    from sessions s left join lateral (
      select ordinal / ${eventsPerGroup}::int as part, json_agg(details::json order by ordinal) as observations
      from history_events where owner=s.owner and session=s.session and kind='usage'
      group by part
    ) e on true where s.summary is null
    order by session,part`.stream.pipe(
    Stream.mapArrayEffect((rows) => decodeRows(rows)),
    Stream.groupAdjacentBy((row) => row.session),
    Stream.runForEach(([session, rows]) =>
      Effect.sync(() => {
        const { project, incomplete, events, summary } = rows[0];

        const counts = summary ?? reconcileUsage(rows.flatMap((row) => row.observations ?? []));

        if (!summary && updates.length < maxSummariesPerRead) {
          updates.push({ session, events, summary: counts });
        }

        const { reported, usage } = counts;

        const prior = projects.get(project) ?? {
          sessions: 0,
          incomplete: 0,
          unknown: 0,
          unknownCached: 0,
          unknownReasoning: 0,
          input: 0,
          output: 0,
          cached: 0,
          reasoning: 0,
          unresolved: 0,
          byModel: new Map<ModelUsage["model"], ModelUsage>(),
        };

        for (const { model, input, output } of counts.byModel) {
          const previous = prior.byModel.get(model) ?? { input: 0, output: 0 };
          prior.byModel.set(model, {
            model,
            input: addKnown(previous.input, input),
            output: addKnown(previous.output, output),
          });
        }

        projects.set(project, {
          project,
          sessions: prior.sessions + 1,
          incomplete: prior.incomplete + Number(incomplete),
          unknown: prior.unknown + Number(!reported),
          unknownCached: prior.unknownCached + Number(!reported || usage.cached === null),
          unknownReasoning: prior.unknownReasoning + Number(!reported || usage.reasoning === null),
          input: addKnown(prior.input, usage.input),
          output: addKnown(prior.output, usage.output),
          cached: addKnown(prior.cached, usage.cached),
          reasoning: addKnown(prior.reasoning, usage.reasoning),
          unresolved: prior.unresolved + usage.unresolved,
          byModel: prior.byModel,
        });
      }),
    ),
  );

  if (updates.length) {
    yield* saveSummaries(owner, updates);
  }

  const totals = Array.from(projects.values(), (row) => ({
    ...row,
    byModel: [...row.byModel.values()].toSorted(compareModels),
    input: row.unknown === row.sessions ? null : row.input,
    output: row.unknown === row.sessions ? null : row.output,
    cached: row.unknownCached === row.sessions ? null : row.cached,
    reasoning: row.unknownReasoning === row.sessions ? null : row.reasoning,
  }));

  return yield* Schema.decodeUnknownEffect(Schema.Array(ProjectUsage))(totals);
});
