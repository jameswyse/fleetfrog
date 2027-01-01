import { Context, Effect, Layer, Option, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { Changes } from "@fleetfrog/protocol/dashboard/changeTopic";
import { ClientGrant, ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import {
  ClientAuthentication,
  Conflict,
  CurrentCaller,
  Denied,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { Role, UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { HubConfig } from "../hubConfig.ts";
import { diagnostic, withConnectionTiming } from "../hubTracing.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { hashGrant } from "./clientGrants.ts";
import { mcpResource } from "./mcpResource.ts";
import { accessCondition, isRotatingAccess } from "./oauth/oauthTokens.ts";
import { cleanClientName } from "./oauth/registeredClient.ts";

import type { Headers } from "effect/http";

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: ClientGrant.fields.id,
      owner: UserId,
      role: Role,
      access: ClientGrant.fields.access,
      projects: ProjectSelection,
      cli_machine: Schema.NullOr(MachineId),
      use_due: Schema.Boolean,
      confirm: Schema.Boolean,
    }),
  ),
);

const usesRecordedEvery = "5 minutes";

const denied = new Denied();
export type Owner = Extract<CurrentCaller["Service"], { _tag: "Owner" }>;

export const requireOwner = CurrentCaller.pipe(
  Effect.filterOrFail(
    (caller): caller is Owner => caller._tag === "Owner",
    () => denied,
  ),
);

export const recordInstallation = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { projects } = yield* HubConfig;

  yield* sql`insert into project_installation (id,storage) values (1,${projects}) on conflict do nothing`;
});

const signedIn = Effect.fn("Projects.session")(function* (
  headers: Headers.Headers,
  intent?: "write",
) {
  const sessions = yield* DashboardSessions;
  const expected = headers["x-fleetfrog-owner"];

  const signedInViewer = sessions.viewer(headers, intent).pipe(
    Effect.catchTag("NotSignedIn", () => Effect.fail(denied)),
    Effect.flatMap((viewer) =>
      viewer._tag === "SignedIn" && (expected === undefined || expected === viewer.userId)
        ? Effect.succeed({
            owner: viewer.userId,
            role: viewer.role,
            sessionHash: viewer.sessionHash,
          })
        : Effect.fail(denied),
    ),
  );

  if (intent !== "write") {
    return yield* signedInViewer;
  }

  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`lock table settings in share mode`;
      const viewer = yield* signedInViewer;
      yield* recordInstallation;

      return viewer;
    }),
  );
});

const authenticateBrowser = Effect.fn(
  "Projects.authorize",
  diagnostic("step"),
)(function* (headers: Headers.Headers) {
  const context = yield* Effect.context<SqlClient.SqlClient | DashboardSessions | HubConfig>().pipe(
    Effect.map(Context.pick(SqlClient.SqlClient, DashboardSessions, HubConfig)),
  );

  const { owner, role, sessionHash } = yield* signedIn(headers);

  const check = (intent?: "write") =>
    signedIn(headers, intent).pipe(
      Effect.provideContext(context),
      Effect.filterOrFail(
        (viewer) => viewer.owner === owner,
        () => denied,
      ),
      rpcStorage,
    );

  const projects = check().pipe(Effect.as("all" as const));

  return CurrentCaller.of({
    _tag: "Owner",
    sessionHash,
    owner,
    role,
    projects,
    history: projects,
    write: check("write").pipe(Effect.asVoid),
  });
});

const bearerCredentials = /^Bearer +(\S+)$/i;

export const authenticateClient = Effect.fn(
  "Projects.authorize",
  diagnostic("step"),
)(function* (authorization: string, resource: string | null) {
  const token = bearerCredentials.exec(authorization)?.[1];

  if (token === undefined) {
    return yield* denied;
  }

  const sql = yield* SqlClient.SqlClient;
  const matches = accessCondition(sql, token);
  const rotating = isRotatingAccess(token);

  const confirm = rotating
    ? sql`exists(select 1 from oauth_tokens where access_hash=${hashGrant(token)} and confirmed_at is null)`
    : sql`false`;

  const useDue = sql`(last_used_at is null or last_used_at < now() - ${usesRecordedEvery}::interval)`;

  const lookup = Effect.fnUntraced(function* (
    operation:
      | "projects"
      | "history"
      | "settings"
      | "fleet"
      | "containers"
      | "containerControl"
      | "containerCleanup"
      | "skillsEdit",
  ) {
    const permission = {
      projects: sql``,
      containerControl: sql`and containers_read and container_control and project_ids is null and users.role='admin'`,
      containerCleanup: sql`and containers_read and container_cleanup and project_ids is null and users.role='admin'`,
      containers: sql`and containers_read and project_ids is null and users.role='admin'`,
      skillsEdit: sql`and skills_edit and project_ids is null`,
      history: sql`and history_read`,
      settings: sql`and settings_write and project_ids is null`,
      fleet: sql`and fleet_actions and project_ids is null`,
    }[operation];

    const lock =
      operation === "settings" ||
      operation === "fleet" ||
      operation === "containerControl" ||
      operation === "containerCleanup" ||
      operation === "skillsEdit"
        ? sql`for share of project_grants, users`
        : sql`for share of project_grants`;

    const [grant] = yield* sql`select project_grants.id,owner,role,access,cli_machine,
      coalesce(to_json(project_ids),'"all"'::json) as projects,${useDue} as use_due, ${confirm} as confirm from project_grants join users on users.id=project_grants.owner
       where ${matches} and (resource is null or resource=${resource}) ${permission} ${lock}`.pipe(
      Effect.flatMap(decodeGrant),
    );

    if (!grant) {
      return yield* denied;
    }

    return grant;
  });

  const {
    id,
    owner,
    role,
    access,
    projects,
    cli_machine: machine,
    use_due: isUseDue,
    confirm: firstUse,
  } = yield* lookup("projects");

  if (access === "edit" && projects !== "all") {
    return yield* denied;
  }

  if (firstUse) {
    yield* sql`update oauth_tokens set confirmed_at=clock_timestamp() where access_hash=${hashGrant(token)} and confirmed_at is null`;
  }

  if (isUseDue) {
    yield* sql`update project_grants set last_used_at=now() where (owner,id) in (
      select owner,id from project_grants where owner=${owner} and id=${id} and ${useDue}
      for no key update skip locked)`;

    const notices = yield* ChangeNotices;
    yield* sql.afterCommit(notices.publish(owner, ["clients"]));
  }

  const check = (
    operation:
      | "projects"
      | "history"
      | "settings"
      | "fleet"
      | "containers"
      | "containerControl"
      | "containerCleanup"
      | "skillsEdit",
  ) =>
    lookup(operation).pipe(
      Effect.filterOrFail(
        (grant) => grant.owner === owner && grant.role === role,
        () => denied,
      ),
      Effect.map((grant) => grant.projects),
      rpcStorage,
    );

  const request = yield* Effect.serviceOption(McpSchema.McpRequestContext);
  const app = Option.isSome(request) ? cleanClientName(request.value.clientInfo?.name ?? "") : "";

  return {
    _tag: "Grant" as const,
    ...((app || machine) && { reportedOrigin: { app: app || "FleetFrog CLI", machine } }),
    rotating,
    id,
    owner,
    role,
    access,
    projects: check("projects"),
    history: check("history"),
    settings: check("settings").pipe(Effect.asVoid),
    containerControl: check("containerControl").pipe(Effect.asVoid),
    containerCleanup: check("containerCleanup").pipe(Effect.asVoid),
    skillsEdit: check("skillsEdit").pipe(Effect.asVoid),
    containers: check("containers").pipe(Effect.asVoid),
    fleetActions: check("fleet").pipe(Effect.asVoid),
  };
});

export const authenticate = (headers: Headers.Headers, signedInResource: string | null = null) =>
  headers.authorization === undefined
    ? authenticateBrowser(headers)
    : authenticateClient(headers.authorization, signedInResource);

const requestCaller = Effect.fnUntraced(function* (
  signedInResource: (request: HttpServerRequest.HttpServerRequest) => string | null,
) {
  const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);

  if (Option.isNone(request)) {
    return yield* denied;
  }

  return yield* authenticate(request.value.headers, signedInResource(request.value));
});

const clientAuthentication = (
  identify: (headers: Headers.Headers) => ReturnType<typeof authenticate | typeof requestCaller>,
) =>
  Layer.effect(ClientAuthentication)(
    Effect.gen(function* () {
      const context = yield* Effect.context<
        SqlClient.SqlClient | DashboardSessions | HubConfig | ChangeNotices
      >().pipe(
        Effect.map(Context.pick(SqlClient.SqlClient, DashboardSessions, HubConfig, ChangeNotices)),
      );

      const notices = yield* ChangeNotices;

      return (effect, { headers, rpc }) =>
        Effect.gen(function* () {
          const caller = yield* identify(headers).pipe(Effect.provideContext(context), rpcStorage);

          return yield* Effect.provideService(effect, CurrentCaller, caller).pipe(
            Effect.tap(() => notices.publish(caller.owner, Context.get(rpc.annotations, Changes))),
          );
        }).pipe(
          Effect.tapError((error) => {
            if (error instanceof Denied || error instanceof Conflict) {
              return Effect.annotateCurrentSpan("fleetfrog.outcome", error._tag);
            }

            return error instanceof StorageUnavailable ||
              error instanceof ProjectsUnavailable ||
              error instanceof LibraryUnavailable
              ? Effect.annotateCurrentSpan("fleetfrog.outcome", "Unavailable")
              : Effect.void;
          }),
          Effect.annotateLogs({ rpc: rpc._tag }),
          withConnectionTiming,
        );
    }),
  );

export const ClientAuthenticationLive = clientAuthentication(() => requestCaller(() => null));
export const McpAuthenticationLive = clientAuthentication(() => requestCaller(mcpResource));
export const SocketAuthenticationLive = clientAuthentication(authenticateBrowser);
