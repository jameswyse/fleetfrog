import { Effect, Redacted, Schema } from "effect";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import {
  HistorySources,
  SessionOrSourceChange,
  PurgeReceipt,
} from "@fleetfrog/protocol/dashboard/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  BodyWindow,
  ProjectUsage,
  SearchResults,
  SessionId,
  SessionList,
  SessionPage,
} from "@fleetfrog/protocol/domain/history";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { HistoryFailure, historyFailure } from "./historyFailure.ts";
import { HistoryRoute } from "./historyPlace.ts";

import type { RpcClientError } from "effect/rpc";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

export const ClientTask = Schema.TaggedUnion({
  Connect: { id: ClientGrant.fields.id },
  Edit: { grant: ClientGrant },
  Revoke: { grant: ClientGrant },
});
export type ClientTask = typeof ClientTask.Type;

const Text = Schema.Redacted(Schema.String);

const EventPage = Schema.Struct({ session: SessionId, from: Schema.Int, window: BodyWindow });

const ToolOrigin = Schema.Struct({ request: EventPage, ordinal: Count });

const Request = Schema.Union([
  Schema.Struct({ session: SessionId, window: Schema.Literal("latest") }),
  EventPage,
]);
export type Request = typeof Request.Type;

const Receipts = Schema.Array(PurgeReceipt);

const Search = Schema.Struct({
  text: Text,
  project: Schema.String,
  cursors: Schema.Array(Schema.String),
});
export type Search = typeof Search.Type;

export const Model = Schema.Struct({
  text: Text,
  picked: Schema.NullOr(
    Schema.Struct({ project: Schema.String, listed: Schema.NullOr(Schema.String) }),
  ),
  submitted: Schema.NullOr(Search),
  returnTo: Schema.NullOr(ToolOrigin),
  focus: Schema.NullOr(Schema.Union([Schema.Literal("part"), Count])),
  client: Schema.NullOr(Schema.Redacted(ClientTask)),
  change: Schema.NullOr(Schema.Redacted(SessionOrSourceChange)),
  saving: Schema.Boolean,
  error: Schema.NullOr(HistoryFailure),
  saved: Schema.String,
  submission: Schema.Int,
  revision: Schema.Int,
  purges: Schema.NullOr(Count),
});
export type Model = typeof Model.Type;

export const initial: Model = {
  text: Redacted.make(""),
  picked: null,
  submitted: null,
  returnTo: null,
  focus: null,
  client: null,
  change: null,
  saving: false,
  error: null,
  saved: "",
  submission: 0,
  revision: 0,
  purges: null,
};

export const Message = UiSchema.TaggedEnum({
  Reset: {},
  ChangedRoute: { previous: HistoryRoute },
  Denied: {},
  Counted: { purges: Count },
  Refresh: {},
  Manage: {},
  Typed: { text: Text },
  Filtered: { project: Schema.String },
  Searched: {},
  BrowsedProject: { project: Schema.String },
  RetriedResults: {},
  Older: { before: Schema.String },
  Newer: {},
  Opened: { request: Request },
  Followed: { origin: ToolOrigin, ordinal: Count },
  PartRequested: { request: Request },
  TimelineLoaded: {},
  Returned: {},
  OpenedClient: { task: Schema.Redacted(ClientTask) },
  ClosedClient: { notice: Schema.String },
  Proposed: { change: Schema.Redacted(SessionOrSourceChange) },
  Cancelled: {},
  Confirmed: {},
  Saved: {},
  Failed: { reason: HistoryFailure },
  RequestedDownload: {},
  ReceivedReceipts: { receipts: Schema.Redacted(Receipts) },
  DownloadFailed: {},
});
export type Message = typeof Message.Type;

const readHistory = <A>(
  owner: string,
  call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
) => OwnerClient.use((api) => api.request(owner, call));

const args = { owner: Schema.String, revision: Schema.Int };
const options = { staleTime: "Infinity", idleTimeToLive: 0, error: ClientError } as const;
export class Sources extends Query.Service<Sources>()("History/sources", {
  ...options,
  args,
  success: HistorySources,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    readHistory(owner, (client) => client("Sources", {})),
  );
}

export class Projects extends Query.Service<Projects>()("History/projects", {
  ...options,
  args,
  success: ProjectSnapshot,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    readHistory(owner, (client) => client("ReadProjects", {})),
  );
}

export class Usage extends Query.Service<Usage>()("History/usage", {
  ...options,
  args,
  success: Schema.Array(ProjectUsage),
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    readHistory(owner, (client) => client("Usage", {})),
  );
}

export const refreshUsage = Command.make("History/refreshUsage", { args }, (input) =>
  Usage.invalidate(input).pipe(Effect.as(Component.noop)),
);

export class ClientGrants extends Query.Service<ClientGrants>()("History/grants", {
  ...options,
  args,
  success: Schema.Array(ClientGrant),
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    readHistory(owner, (client) => client("ListGrants", {})),
  );
}

export class Deletions extends Query.Service<Deletions>()("History/deletions", {
  ...options,
  staleTime: 0,
  refetchInterval: "5 seconds",
  args,
  success: Count,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    readHistory(owner, (client) => client("PurgeCount", {})),
  );
}

export class Results extends Query.Service<Results>()("History/results", {
  ...options,
  args: { ...args, submission: Schema.Int, search: Search },
  success: Schema.Union([SessionList, SearchResults]),
}) {
  static readonly layer = this.toLayer(({ owner, search: { text, project, cursors } }) => {
    const before = cursors.at(-1);

    const filter = { ...(project && { project }), ...(before && { before }) };
    const phrase = Redacted.value(text);

    return phrase
      ? readHistory(owner, (client) => client("Search", { text: phrase, ...filter }))
      : readHistory(owner, (client) => client("Sessions", filter));
  });
}
export class Timeline extends Query.Service<Timeline>()("History/session", {
  ...options,
  args: { ...args, submission: Schema.Int, request: Request },
  success: SessionPage,
}) {
  static readonly layer = this.toLayer(({ owner, request }) =>
    readHistory(owner, (client) => client("Session", request)),
  );
}

export class SaveHistory extends Command.Service<SaveHistory>()("History/save", {
  args: { owner: Schema.String, change: Schema.Redacted(SessionOrSourceChange) },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, change }) =>
          api
            .write(owner, ({ request }) => {
              const { _tag, ...input } = Redacted.value(change);

              return request<unknown>((client) => client(_tag, input));
            })
            .pipe(
              Effect.match({
                onSuccess: () => Message.Saved(),
                onFailure: (error) => Message.Failed({ reason: historyFailure(error) }),
              }),
            ),
    ),
  );
}

export class ReadReceipts extends Command.Service<ReadReceipts>()("History/readReceipts", {
  args: { owner: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner }) =>
          api
            .request(owner, (client) => client("Receipts", {}))
            .pipe(
              Effect.match({
                onSuccess: (receipts) =>
                  Message.ReceivedReceipts({ receipts: Redacted.make(receipts) }),
                onFailure: (error) =>
                  error._tag === "Denied" ? Message.Denied() : Message.DownloadFailed(),
              }),
            ),
    ),
  );
}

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
export const toolHeading = Html.ref("ToolEvent", "h3");

export const focusTool = (ordinal: number) =>
  HtmlCommand.focus(toolHeading.at(ordinal), () => Component.noop);

export const part = Html.ref("EventPart", "p");
export const focusPart = HtmlCommand.focus(part, () => Component.noop);
