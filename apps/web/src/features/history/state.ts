import { Effect, Redacted, Schedule, Schema, Stream } from "effect";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";

import {
  Grants,
  HistorySources,
  ManageHistory,
  PurgeReceipt,
} from "@fleetfrog/protocol/dashboard/history";
import {
  BodyWindow,
  ProjectUsage,
  SearchResults,
  SessionId,
  SessionPage,
} from "@fleetfrog/protocol/domain/history";
import { ProjectError, ProjectSnapshot, projectClient } from "@fleetfrog/protocol/projects";

const Text = Schema.Redacted(Schema.String);
const Request = Schema.Struct({ session: SessionId, from: Schema.Int, window: BodyWindow });
export type Request = typeof Request.Type;

const Change = Schema.Union([
  ManageHistory.cases.Approve,
  ManageHistory.cases.Stop,
  ManageHistory.cases.Permit,
  ManageHistory.cases.Purge,
]);
export type Change = typeof Change.Type;

const Receipts = Schema.Array(PurgeReceipt);
export type Receipts = typeof Receipts.Type;

const Search = Schema.Struct({
  text: Text,
  project: Schema.String,
  cursors: Schema.Array(Schema.String),
});
export type Search = typeof Search.Type;

export const Model = Schema.Struct({
  text: Text,
  project: Schema.String,
  search: Schema.NullOr(Search),
  request: Schema.NullOr(Request),
  manage: Schema.Boolean,
  change: Schema.NullOr(Schema.Redacted(Change)),
  saving: Schema.Boolean,
  error: Schema.NullOr(ProjectError.fields.reason),
  saved: Schema.String,
  submission: Schema.Int,
  revision: Schema.Int,
});
export type Model = typeof Model.Type;

export const initial: Model = {
  text: Redacted.make(""),
  project: "",
  search: null,
  request: null,
  manage: false,
  change: null,
  saving: false,
  error: null,
  saved: "",
  submission: 0,
  revision: 0,
};

export const Message = UiSchema.TaggedEnum({
  Reset: {},
  Denied: {},
  Refresh: {},
  Manage: {},
  Typed: { text: Text },
  Filtered: { project: Schema.String },
  Searched: {},
  RetriedMatches: {},
  Older: { before: Schema.String },
  Newer: {},
  Opened: { request: Request },
  Returned: {},
  Proposed: { change: Schema.Redacted(Change) },
  Cancelled: {},
  Confirmed: {},
  Saved: {},
  Failed: { reason: ProjectError.fields.reason },
  Downloaded: { receipts: Schema.Redacted(Receipts) },
});
export type Message = typeof Message.Type;

const args = { owner: Schema.String, revision: Schema.Int };
const options = { staleTime: 0, idleTimeToLive: 0, error: ProjectError };
export class Sources extends Query.StreamService<Sources>()("History/sources", {
  idleTimeToLive: 0,
  error: ProjectError,
  args,
  success: HistorySources,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    Stream.fromEffectSchedule(
      projectClient({ owner }).historySources,
      Schedule.spaced("5 seconds"),
    ).pipe(Stream.changesWith(() => true)),
  );
}

export class Projects extends Query.Service<Projects>()("History/projects", {
  ...options,
  args,
  success: ProjectSnapshot,
}) {
  static readonly layer = this.toLayer(({ owner }) => projectClient({ owner }).read);
}

export class Usage extends Query.Service<Usage>()("History/usage", {
  ...options,
  args,
  success: Schema.Array(ProjectUsage),
}) {
  static readonly layer = this.toLayer(({ owner }) => projectClient({ owner }).historyUsage);
}

export const refreshUsage = Command.make("History/refreshUsage", { args }, (input) =>
  Usage.invalidate(input).pipe(Effect.as(Component.noop)),
);

export class ClientGrants extends Query.Service<ClientGrants>()("History/grants", {
  ...options,
  args,
  success: Grants,
}) {
  static readonly layer = this.toLayer(({ owner }) => projectClient({ owner }).grants);
}

export class Deletions extends Query.Service<Deletions>()("History/receipts", {
  ...options,
  args,
  success: Receipts,
}) {
  static readonly layer = this.toLayer(({ owner }) => projectClient({ owner }).historyReceipts);
}

export class Matches extends Query.Service<Matches>()("History/matches", {
  ...options,
  args: { ...args, submission: Schema.Int, search: Search },
  success: SearchResults,
}) {
  static readonly layer = this.toLayer(({ owner, search: { text, project, cursors } }) => {
    const before = cursors.at(-1);

    return projectClient({ owner }).searchHistory({
      text: Redacted.value(text),
      ...(project && { project }),
      ...(before && { before }),
    });
  });
}
export class Timeline extends Query.Service<Timeline>()("History/session", {
  ...options,
  args: { ...args, request: Request },
  success: SessionPage,
}) {
  static readonly layer = this.toLayer(({ owner, request }) =>
    projectClient({ owner }).readSession(request),
  );
}

export const save = Command.make(
  "History/save",
  { args: { owner: Schema.String, change: Schema.Redacted(Change) } },
  ({ owner, change }) =>
    projectClient({ owner })
      .changeHistory(Redacted.value(change))
      .pipe(
        Effect.match({
          onSuccess: () => Message.Saved(),
          onFailure: (error) => Message.Failed({ reason: error.reason }),
        }),
      ),
);

export const download = Command.make(
  "History/download",
  { args: { receipts: Schema.Redacted(Receipts) } },
  ({ receipts }) =>
    HtmlFiles.download(
      new File([JSON.stringify(Redacted.value(receipts), null, 2)], "purges.json", {
        type: "application/json",
      }),
    ).pipe(Effect.as(Component.noop)),
);

export const heading = Html.ref("History", "h1");
export const focusHeading = HtmlCommand.focus(heading, () => Component.noop);
