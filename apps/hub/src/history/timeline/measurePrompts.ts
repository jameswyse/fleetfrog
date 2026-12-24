import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { addTokens } from "../../usage/modelResponses.ts";
import { responseCosts } from "../../usage/responseCosts.ts";
import { belongsToPrompt } from "../usageFormats.ts";
import { eventTime, offsetFrom } from "./eventTime.ts";
import { placeFamily } from "./placeFamily.ts";
import { runsWithWork } from "./placeRuns.ts";
import { addRuns, responsesCountedHere, totalsWithSubagents } from "./runTotals.ts";

import type { SessionId, TokenCounts } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { HistoryReader } from "../visibleHistory.ts";
import type { Run } from "./placeRuns.ts";
import type { RunTotal } from "./runTotals.ts";

const decodeActivity = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ at: Schema.NullOr(Schema.String), worked: Schema.Boolean })),
);

const readActivity = Effect.fnUntraced(function* (owner: UserId, runs: readonly Run[]) {
  const sql = yield* SqlClient.SqlClient;
  const spans = JSON.stringify(runs.map(({ session, from, to }) => ({ session, from, to })));

  const activity = yield* sql`select a.at,a.worked
    from jsonb_array_elements(${spans}::jsonb) with ordinality r(span,position)
    left join retained_history_sessions s
      on s.owner=${owner} and s.session=(r.span->>'session')::uuid
    cross join lateral (
      select max(at) filter (where at like '____-__-__T__:__:__%Z') as at,
        coalesce(bool_or(kind in ('assistant','call')),false) as worked
      from (
        select e.kind,e.details::json->>'at' as at from history_events e
        where e.owner=s.owner and e.session=s.session
          and e.ordinal>=(r.span->>'from')::integer and e.ordinal<(r.span->>'to')::integer
          and e.kind in ('assistant','call','result','usage') and ${belongsToPrompt(sql)}
        offset 0
      ) recorded
    ) a order by r.position`.pipe(Effect.flatMap(decodeActivity));

  return new Map(
    Array.zip(runs, activity).map(([run, { at, worked }]) => [run, { at: eventTime(at), worked }]),
  );
});

export interface PromptTotal extends RunTotal {
  readonly tokens: TokenCounts | null;
  readonly usageIncluded: boolean;
}

export function timeTaken(from: number | null, until: number | null) {
  return from === until ? null : offsetFrom(from, until);
}

export const measurePrompts = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const { owner } = reader;
  const family = yield* placeFamily(reader, session);
  const { prompts, runs, responses, reported, isSettled } = family;
  const activity = yield* readActivity(owner, runs);

  const workedItself = (run: Run) => reported.has(run) || activity.get(run)?.worked === true;
  const working = runsWithWork(runs, workedItself);

  const position = new Map(runs.map((run, index) => [run, index]));
  const counted = yield* responsesCountedHere(owner, family);
  const costs = yield* responseCosts([...counted], ({ run }) => position.get(run) ?? 0);
  const responsesOf = Map.groupBy(counted, ({ run }) => run);

  const countedKeys = new Set([...counted].map(({ key }) => key));

  const responsesDuring = Map.groupBy(
    responses.filter(({ run, ordinal }) => ordinal >= run.from),
    ({ run }) => run,
  );

  const totals = totalsWithSubagents(
    working,
    (run): PromptTotal => {
      const cost = costs.get(position.get(run) ?? 0);

      return {
        end: activity.get(run)?.at ?? null,
        known: cost?.known ?? null,
        complete: isSettled(run) && cost?.complete !== false,
        tokens: (responsesOf.get(run) ?? []).reduce(addTokens, null),
        usageIncluded:
          responsesDuring.get(run)?.every(({ key }) => countedKeys.has(key)) ??
          activity.get(run)?.worked !== true,
      };
    },
    (host, run) => ({
      ...addRuns(host, run),
      tokens: addTokens(host.tokens, run.tokens),
      usageIncluded: host.usageIncluded && run.usageIncluded,
    }),
  );

  const [opening, ...asked] = prompts;

  return {
    prompts: asked.length === 0 || totals.has(opening) ? prompts : asked,
    runs,
    totals,
    ownDuration: (prompt: Run) =>
      workedItself(prompt) ? timeTaken(prompt.at, activity.get(prompt)?.at ?? null) : 0,
  };
});
