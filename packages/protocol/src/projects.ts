import { Effect, Option, Redacted, Schedule, Schema, Stream } from "effect";
import { HttpTraceContext } from "effect/http";

import { SearchResults, SessionPage } from "./domain/history.ts";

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
  purpose: Schema.Trim.check(Schema.isMaxLength(100)),
};

export const ProjectCommand = Schema.TaggedUnion({
  Create: { ...command, name: Name },
  Rename: { ...command, name: Name, revision: Revision },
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
});
export type Project = typeof Project.Type;

export const ProjectSnapshot = Schema.Struct({
  projects: Schema.Array(Project),
  repositories: Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
});
export type ProjectSnapshot = typeof ProjectSnapshot.Type;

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
    body: ProjectCommand | HistoryRead | null,
    route = "projects",
  ) {
    const span = yield* Effect.option(Effect.currentSpan);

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
              : { "x-fleetfrog-owner": access.owner }),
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
    searchHistory: (input: Omit<Extract<HistoryRead, { _tag: "Search" }>, "_tag">) =>
      request(SearchResults, { _tag: "Search", ...input }, "history"),
    readSession: (input: Omit<Extract<HistoryRead, { _tag: "Session" }>, "_tag">) =>
      request(SessionPage, { _tag: "Session", ...input }, "history"),
    execute: (input: ProjectCommand) => request(ProjectReceipt, input),
  };
}
