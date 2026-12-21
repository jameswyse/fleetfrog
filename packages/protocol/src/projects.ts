import { Effect, Option, Redacted, References, Schedule, Schema, Stream, Tracer } from "effect";
import { HttpClient, HttpTraceContext } from "effect/http";

import { ClientGrant, GrantReceipt, IssuedGrant } from "./dashboard/clientGrants.ts";
import {
  HistorySources,
  MoveReceipt,
  PermitReceipt,
  PurgeReceipt,
  SourceReceipt,
} from "./dashboard/history.ts";
import {
  DirectoryReceipt,
  ProjectDirectory,
  type DirectoryChange,
  type DirectoryRead,
} from "./dashboard/projectDirectory.ts";
import { isWithin } from "./domain/cloneDestination.ts";
import { Count } from "./domain/count.ts";
import { ProjectUsage, SearchResults, SessionList, SessionPage } from "./domain/history.ts";

import type { GrantChange, GrantRequest } from "./dashboard/clientGrants.ts";
import type { HistoryChange, ManageHistory } from "./dashboard/history.ts";
import type { HistoryRead } from "./domain/history.ts";

const Id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
const Revision = Schema.Int.check(Schema.isGreaterThan(0));
const Name = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const command = { projectId: Id, commandId: Id };

const link = {
  linkId: Id,
  key: Schema.String.check(
    Schema.isPattern(/^(?:remote|root):[\s\S]+$/u),
    Schema.isMaxLength(2048),
  ),
  title: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(100))),
  purpose: Schema.Trim.check(Schema.isMaxLength(100)),
};

export const referencePatterns = {
  numericId: /^[1-9][0-9]{0,29}$/u,
  slug: /^[a-z0-9][a-z0-9_\x2d]{0,99}$/u,
  // oxlint-disable-next-line eslint/no-control-regex -- MCP clients can read the pattern without Unicode mode, so exclude both control ranges explicitly.
  path: /^(?:\/(?!\.{1,2}(?:\/|$))[^\x00-\x1f\x2f\x7f-\x9f]+)+$/u,
  site: /^(?:[a-z0-9](?:[a-z0-9\x2d]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u,
  accountId: /^[0-9]{12}$/u,
};

const numericId = Schema.String.check(Schema.isPattern(referencePatterns.numericId));
const slug = Schema.String.check(Schema.isPattern(referencePatterns.slug));

export const ProjectLocation = Schema.Struct({
  machineId: Id,
  path: Schema.String.check(Schema.isMaxLength(4096), Schema.isPattern(referencePatterns.path)),
});
export type ProjectLocation = typeof ProjectLocation.Type;

const jiraSite = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(referencePatterns.site),
);

export const ReferenceTarget = Schema.TaggedUnion({
  Folder: ProjectLocation.fields,
  JiraProject: {
    site: jiraSite,
    key: Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]{0,99}$/u)),
  },
  JiraBoard: {
    site: jiraSite,
    boardId: numericId,
  },
  SentryProject: { organization: slug, projectId: numericId },
  AwsAccount: {
    accountId: Schema.String.check(Schema.isPattern(referencePatterns.accountId)),
    region: Schema.optionalKey(slug),
  },
});
export type ReferenceTarget = typeof ReferenceTarget.Type;

const reference = {
  linkId: Id,
  target: ReferenceTarget,
  label: Name,
  purpose: link.purpose,
  resource: Schema.optionalKey(Name),
  environment: Schema.optionalKey(Name),
};

export const ProjectReference = Schema.Struct({ ...reference, revision: Revision });
export type ProjectReference = typeof ProjectReference.Type;

export const ProjectCommand = Schema.TaggedUnion({
  Create: { ...command, name: Name },
  Rename: { ...command, name: Name, revision: Revision },
  Delete: { ...command, revision: Revision },
  AddReference: { ...command, ...reference },
  EditReference: { ...command, ...reference, revision: Revision },
  RemoveReference: { ...command, linkId: Id, revision: Revision },
  Link: { ...command, ...link },
  Correct: { ...command, ...link, revision: Revision },
  Unlink: { ...command, linkId: Id, revision: Revision },
});
export type ProjectCommand = typeof ProjectCommand.Type;

export const ProjectReceipt = Schema.Struct({
  ...command,
  revision: Revision,
  status: Schema.Literals(["Saved", "Unchanged", "CatchingUp"]),
});
export type ProjectReceipt = typeof ProjectReceipt.Type;

export const ProjectCopy = Schema.Struct({
  machineId: Id,
  machine: Schema.String,
  path: Schema.String,
  worktree: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  online: Schema.Boolean,
  archived: Schema.Boolean,
  observedAt: Schema.String,
});
export type ProjectCopy = typeof ProjectCopy.Type;

export const SavedLink = Schema.Struct({ ...link, revision: Revision });

export const ProjectLink = Schema.Struct({
  ...SavedLink.fields,
  copies: Schema.Array(ProjectCopy),
});
export type ProjectLink = typeof ProjectLink.Type;

export const Project = Schema.Struct({
  projectId: Id,
  name: Name,
  revision: Revision,
  links: Schema.Array(ProjectLink),
  references: Schema.Array(ProjectReference).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
});
export type Project = typeof Project.Type;

export function linkedFolders(project: Project) {
  return project.references.flatMap(({ target }) =>
    target._tag === "Folder"
      ? [{ project: project.projectId, machineId: target.machineId, path: target.path }]
      : [],
  );
}

export const ProjectSnapshot = Schema.Struct({
  projects: Schema.Array(Project),
  machines: Schema.Array(Schema.Struct({ machineId: Id, label: Schema.String })),
  repositories: Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
});
export type ProjectSnapshot = typeof ProjectSnapshot.Type;

const isFolderPath = Schema.is(ProjectLocation.fields.path);

export function locateProjects(snapshot: ProjectSnapshot, { machineId, path }: ProjectLocation) {
  const matches = snapshot.projects.flatMap(({ projectId, name, references, links }) => {
    const folders = references.flatMap(({ target, ...folder }) =>
      target._tag === "Folder" && target.machineId === machineId && isWithin(path, target.path)
        ? [{ ...folder, path: target.path }]
        : [],
    );

    const repositories = links.flatMap((repository) => {
      const copies = repository.copies.filter(
        (copy) =>
          copy.machineId === machineId && isFolderPath(copy.path) && isWithin(path, copy.path),
      );

      return copies.length ? [{ ...repository, copies }] : [];
    });

    return folders.length || repositories.length
      ? [{ projectId, name, folders, links: repositories }]
      : [];
  });

  return {
    machineId,
    machine: snapshot.machines.find((item) => item.machineId === machineId)?.label ?? null,
    matches,
  };
}

export class ProjectError extends Schema.TaggedError<
  ProjectError,
  { readonly brand: unique symbol }
>()("ProjectError", {
  reason: Schema.Literals(["Denied", "Invalid", "Conflict", "Unavailable"]),
}) {}

const unavailable = new ProjectError({ reason: "Unavailable" });

export function projectClient(
  access: { readonly url: string; readonly token: Redacted.Redacted } | { readonly owner: string },
) {
  const request = Effect.fn("Projects.request")(function* <A>(
    schema: Schema.Decoder<A>,
    body:
      | ProjectCommand
      | HistoryRead
      | ManageHistory
      | GrantRequest
      | DirectoryChange
      | typeof DirectoryRead.Type
      | null,
    route = "projects",
  ) {
    const span =
      (yield* References.TracerEnabled) &&
      !(yield* Tracer.DisablePropagation) &&
      (yield* HttpClient.TracerPropagationEnabled)
        ? yield* Effect.option(Effect.currentSpan)
        : Option.none();

    const { status, json } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(`${"url" in access ? access.url : ""}/rpc/${route}`, {
          method: "POST",
          signal,
          redirect: "error",
          headers: {
            "content-type": "application/json",
            ...(Option.isSome(span) && HttpTraceContext.toHeaders(span.value)),
            ...("token" in access
              ? { authorization: `Bearer ${Redacted.value(access.token)}` }
              : {
                  "x-fleetfrog-owner": access.owner,
                  ...(route === "history" && { "x-fleetfrog-history-tools": "1" }),
                }),
          },
          body: JSON.stringify(body),
        });

        return { status: response.status, json: response.ok ? await response.json() : undefined };
      },
      catch: () => unavailable,
    }).pipe(
      Effect.timeoutOrElse({ duration: "15 seconds", orElse: () => Effect.fail(unavailable) }),
    );

    if (status !== 200) {
      return yield* new ProjectError({
        reason:
          ({ 403: "Denied", 409: "Conflict", 400: "Invalid" } as const)[status] ?? "Unavailable",
      });
    }

    return yield* Schema.decodeUnknownEffect(schema)(json).pipe(Effect.mapError(() => unavailable));
  });

  const read = request(ProjectSnapshot, null);

  return {
    read,
    watch: (interval: "2 seconds" | "1 minute" = "2 seconds") =>
      Stream.fromEffectSchedule(read, Schedule.spaced(interval)),
    directory: (since: number | null) =>
      request(Schema.NullOr(ProjectDirectory), { since }, "projects/directory"),
    arrange: (change: DirectoryChange) => request(DirectoryReceipt, change, "projects/directory"),
    historyUsage: (input: Omit<Extract<HistoryRead, { _tag: "Usage" }>, "_tag"> = {}) =>
      request(Schema.Array(ProjectUsage), { _tag: "Usage", ...input }, "history"),
    historyReceipts: request(Schema.Array(PurgeReceipt), { _tag: "Receipts" }, "history"),
    purgeCount: request(Count, { _tag: "PurgeCount" }, "history"),
    historySources: request(HistorySources, { _tag: "Sources" }, "history"),
    grants: request(Schema.Array(ClientGrant), { _tag: "List" }, "projects/grants"),
    issueReader: (change: Extract<GrantChange, { _tag: "IssueReader" }>) =>
      request(IssuedGrant, change, "projects/grants"),
    changeGrant: (change: Exclude<GrantChange, { _tag: "IssueReader" }>) =>
      request(GrantReceipt, change, "projects/grants"),
    changeHistory: Effect.fnUntraced(function* (change: HistoryChange) {
      switch (change._tag) {
        case "Approve":
        case "Stop":
          return yield* request(SourceReceipt, change, "history");
        case "Permit":
          return yield* request(PermitReceipt, change, "history");
        case "Move":
          return yield* request(MoveReceipt, change, "history");
        case "Purge":
          return yield* request(PurgeReceipt, change, "history");

        default: {
          const _exhaustive: never = change;

          return _exhaustive;
        }
      }
    }),
    listSessions: (input: Omit<Extract<HistoryRead, { _tag: "Sessions" }>, "_tag">) =>
      request(SessionList, { _tag: "Sessions", ...input }, "history"),
    searchHistory: (input: Omit<Extract<HistoryRead, { _tag: "Search" }>, "_tag">) =>
      request(SearchResults, { _tag: "Search", ...input }, "history"),
    readSession: (input: Omit<Extract<HistoryRead, { _tag: "Session" }>, "_tag">) =>
      request(SessionPage, { _tag: "Session", ...input }, "history"),
    execute: (input: ProjectCommand) => request(ProjectReceipt, input),
  };
}
