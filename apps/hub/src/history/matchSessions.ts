import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RepositorySessions } from "@fleetfrog/protocol/dashboard/history";
import { isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import { SessionId, type ProjectId } from "@fleetfrog/protocol/domain/history";

import { listProjects } from "../projects/projectAccess.ts";
import { shareProjectWithSubagents } from "./conversationProject.ts";
import { compareMovedForks, separateCodexCopies } from "./copies/conversationCopies.ts";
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

const regroupMovedCopies = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly (typeof SessionId.Type)[],
) {
  yield* separateCodexCopies(owner, sessions);
  yield* compareMovedForks(owner, sessions);
});

export const undoMovesInto = Effect.fn("History.undoMovesInto")(function* (
  owner: UserId,
  project: typeof ProjectId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const restored = yield* sql`update history_sessions
    set assigned_project=null,previous_projects=array_append(previous_projects,assigned_project)
    where owner=${owner} and assigned_project=${project}
    returning session`.pipe(Effect.flatMap(decodeMatched));

  yield* regroupMovedCopies(
    owner,
    restored.map(({ session }) => session),
  );
});

const scratchpad =
  "^/(?:private/)?tmp/claude(?:-[0-9]+)?/(-[^/]+)/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/scratchpad(?:/|$)";

const decodeScratchpads = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      machine: Schema.String,
      folder: Schema.String,
      repository: Schema.NullOr(Schema.String),
      project: Schema.NullOr(Schema.String),
      starter: Schema.NullOr(SessionId),
      previous: Schema.NullOr(Schema.String),
      inherited: Schema.NullOr(Schema.String),
      required: Schema.Array(Schema.String),
    }),
  ),
);

const placeScratchLevel = Effect.fnUntraced(function* (
  owner: UserId,
  changed?: readonly (typeof SessionId.Type)[],
) {
  const sql = yield* SqlClient.SqlClient;

  const children = yield* sql`select c.session,c.machine,c.folder,c.repository,c.project,
      c.scratch_project as previous,p.session as starter,coalesce(p.assigned_project,p.project) as inherited,
      array_remove(p.previous_projects || array[p.project,p.assigned_project],null) as required
    from history_sessions c cross join lateral regexp_match(c.folder, ${scratchpad}) path(parts)
    left join history_sessions p on p.owner=c.owner and p.machine=c.machine
      and p.source_tool='claude-code' and p.source_session=path.parts[2]::uuid
      and p.subagent is null and not p.purged and p.session<>c.session
      and p.responded_at<c.started_at and p.started_at<c.started_at
      and regexp_replace(p.folder,'[^a-zA-Z0-9]','-','g')=path.parts[1]
    where c.owner=${owner} and c.machine is not null and c.folder like '%/scratchpad%' and not c.purged and c.parent is null
      and path.parts is not null and not ('..'=any(string_to_array(c.folder,'/')))
      and c.sender is null and (p.session is not null or c.started_by is null)
      ${
        changed
          ? sql`and (c.session=any(${changed}::uuid[]) or c.started_by=any(${changed}::uuid[])
        or p.session=any(${changed}::uuid[]))`
          : sql``
      }`.pipe(Effect.flatMap(decodeScratchpads));

  if (children.length === 0) {
    return [];
  }

  const projects = yield* listProjects(owner);

  const links = children.map((child) => {
    const matches = matchingProjects(projects, child);
    const inherit = matches.length === 0 && child.repository === null;

    const previous =
      projects.find(({ projectId }) => projectId === child.previous)?.projectId ?? null;

    const inherited = child.starter === null ? previous : child.inherited;
    const project = inherit ? inherited : chooseProject(matches, child.project);

    return {
      session: child.session,
      starter: child.starter,
      project,
      scratch: inherit ? inherited : null,
      required: inherit ? child.required : [],
    };
  });

  const placed =
    yield* sql`update history_sessions h set started_by=c.starter,project=c.project,scratch_project=c.scratch,
      previous_projects=array(select distinct id from unnest(
        h.previous_projects || array[h.project] || c.required
      ) id where id is not null and id is distinct from c.project)
    from jsonb_to_recordset(${JSON.stringify(links)}::jsonb) as c(session uuid,starter uuid,project text,scratch text,required text[])
    where h.owner=${owner} and h.session=c.session
      and ((h.started_by,h.project,h.scratch_project) is distinct from (c.starter,c.project,c.scratch)
        or not (h.previous_projects || array[h.project]) @> c.required)
    returning h.session`.pipe(Effect.flatMap(decodeMatched));

  const sessions = placed.map(({ session }) => session);

  if (sessions.length > 0) {
    yield* shareProjectWithSubagents(owner, sessions);
  }

  return sessions;
});

export const placeScratchSessions = Effect.fnUntraced(function* (
  owner: UserId,
  changed?: readonly (typeof SessionId.Type)[],
) {
  const placed = new Set<typeof SessionId.Type>();
  let sessions = yield* placeScratchLevel(owner, changed);

  while (sessions.length > 0) {
    for (const session of sessions) {
      placed.add(session);
    }

    sessions = yield* placeScratchLevel(owner, sessions);
  }

  yield* regroupMovedCopies(owner, [...placed]);

  return [...placed];
});

export const matchSessions = Effect.fn("History.matchSessions")(function* (owner: UserId) {
  const matched = yield* match(owner);

  const sessions = matched.map(({ session }) => session);
  yield* shareProjectWithSubagents(owner, sessions);
  yield* regroupMovedCopies(owner, sessions);
  yield* placeScratchSessions(owner);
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
