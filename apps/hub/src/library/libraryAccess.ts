import { Effect } from "effect";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { selectedProjectsExist } from "../projects/projectAccess.ts";
import { ProjectStore } from "../projects/projectStore.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export interface LibraryReader {
  readonly owner: UserId;
  readonly projects: ProjectSelection;
  readonly trash: boolean;
}

const denied = new Denied();

export const libraryReader = Effect.gen(function* () {
  const caller = yield* CurrentCaller;

  return {
    owner: caller.owner,
    projects: yield* caller.projects,
    trash: caller._tag === "Owner",
  } satisfies LibraryReader;
});

export const wholeLibrary = Effect.gen(function* () {
  const { owner, projects } = yield* libraryReader;

  return projects === "all" ? owner : yield* denied;
});

export const libraryEditor = Effect.gen(function* () {
  const caller = yield* CurrentCaller;
  const { removing } = yield* ProjectStore;

  if (caller._tag === "Owner") {
    yield* caller.write;
  } else if (caller.access !== "edit" || (yield* caller.projects) !== "all") {
    return yield* denied;
  }

  if (removing.has(caller.owner)) {
    return yield* denied;
  }

  return caller;
});

export const libraryOwner = requireOwner.pipe(
  Effect.andThen(libraryEditor),
  Effect.map(({ owner }) => owner),
);

export function openItems(
  sql: SqlClient.SqlClient,
  { owner, projects }: Pick<LibraryReader, "owner" | "projects">,
) {
  return sql`i.owner=${owner} and i.last_version>0
    ${projects === "all" ? sql`` : sql`and i.project_id=any(${projects}::text[])`}`;
}

export const clientLabel = (
  sql: SqlClient.SqlClient,
  caller: CurrentCaller["Service"],
  grant: Statement.Fragment,
) =>
  caller._tag === "Grant"
    ? sql`null`
    : sql`(select label from project_grants where owner=i.owner and id=${grant})`;

export const requireProject = Effect.fnUntraced(function* (
  owner: UserId,
  project: string | null | undefined,
) {
  if (project && !(yield* selectedProjectsExist(owner, [project]))) {
    return yield* denied;
  }

  return undefined;
});

export const projectsReady = Effect.fnUntraced(function* (project: string | null | undefined) {
  if (project) {
    yield* ProjectStore.use((store) => store.available);
  }
});
