import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RepositorySessions } from "@fleetfrog/protocol/dashboard/history";
import { isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import { SessionId, type ProjectId } from "@fleetfrog/protocol/domain/history";

import { listProjects } from "../projects/projectAccess.ts";
import { shareProjectWithSubagents } from "./conversationProject.ts";
import { isoTime } from "./sessionHeader.ts";

import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { UserId } from "@fleetfrog/protocol/domain/user";

interface SessionPlace {
  readonly machine: string | null;
  readonly folder: string | null;
  readonly repository: string | null;
}

function matchingProjects(
  projects: readonly SavedProject[],
  { machine, folder, repository }: SessionPlace,
) {
  const linkedFolders = projects.flatMap(({ projectId, references }) =>
    references.flatMap(({ target }) =>
      target._tag === "Folder" &&
      target.machineId === machine &&
      folder !== null &&
      isWithin(folder, target.path)
        ? [{ projectId, depth: target.path.length }]
        : [],
    ),
  );

  if (linkedFolders.length > 0) {
    const deepest = Math.max(...linkedFolders.map(({ depth }) => depth));

    return linkedFolders.flatMap(({ projectId, depth }) => (depth === deepest ? [projectId] : []));
  }

  return projects.flatMap(({ projectId, links }) =>
    links.some(({ key }) => key === repository) ? [projectId] : [],
  );
}

function chooseProject(matches: readonly string[], current: string | null) {
  if (current !== null && matches.includes(current)) {
    return current;
  }

  const [project = null, ...others] = new Set(matches);

  return others.length === 0 ? project : null;
}

const decodePlaces = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      machine: Schema.NullOr(Schema.String),
      folder: Schema.NullOr(Schema.String),
      repository: Schema.NullOr(Schema.String),
      project: Schema.NullOr(Schema.String),
    }),
  ),
);

const decodeMatched = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

const hasParent = (sql: SqlClient.SqlClient) =>
  sql`exists(select 1 from history_sessions p
    where p.owner=h.owner and p.session=h.parent and not p.purged)`;

const match = Effect.fnUntraced(function* (owner: UserId, session?: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const matchable = sql`h.owner=${owner} and not h.purged and h.assigned_project is null
    and not ${hasParent(sql)}
    ${session ? sql`and h.session=${session}` : sql``}`;

  const places = yield* sql`select distinct h.machine,h.folder,h.repository,h.project
    from history_sessions h where ${matchable}`.pipe(Effect.flatMap(decodePlaces));

  if (places.length === 0) {
    return [];
  }

  const projects = yield* listProjects(owner);

  const changes = places.flatMap((place) => {
    const next = chooseProject(matchingProjects(projects, place), place.project);

    return next === place.project ? [] : [{ ...place, next }];
  });

  if (changes.length === 0) {
    return [];
  }

  return yield* sql`update history_sessions h set project=c.next,
      previous_projects=array_remove(array_remove(array_append(h.previous_projects,h.project),null),c.next)
    from jsonb_to_recordset(${JSON.stringify(changes)}::jsonb)
      as c(machine text,folder text,repository text,project text,next text)
    where ${matchable} and h.machine is not distinct from c.machine
      and h.folder is not distinct from c.folder
      and h.repository is not distinct from c.repository
      and h.project is not distinct from c.project
    returning h.session`.pipe(Effect.flatMap(decodeMatched));
});

export const matchSession = Effect.fn("History.matchSession")(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  yield* match(owner, session);
});

export const undoMovesInto = Effect.fn("History.undoMovesInto")(function* (
  owner: UserId,
  project: typeof ProjectId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions
    set assigned_project=null,previous_projects=array_append(previous_projects,assigned_project)
    where owner=${owner} and assigned_project=${project}`;
});

export const matchSessions = Effect.fn("History.matchSessions")(function* (owner: UserId) {
  const matched = yield* match(owner);

  yield* shareProjectWithSubagents(
    owner,
    matched.map(({ session }) => session),
  );
});

const decodeRepositories = Schema.decodeUnknownEffect(Schema.Array(RepositorySessions));

export const repositoriesWithoutProject = Effect.fn("History.repositoriesWithoutProject")(
  function* (owner: UserId) {
    const sql = yield* SqlClient.SqlClient;

    return yield* sql`select repository,count(*)::integer as sessions,
        ${isoTime(sql, sql`max(active_at)`)} as "activeAt"
      from retained_history_sessions h
      where owner=${owner} and project is null and repository is not null and copy_of is null
        and not ${hasParent(sql)}
      group by repository order by max(active_at) desc nulls last,repository`.pipe(
      Effect.flatMap(decodeRepositories),
    );
  },
);
