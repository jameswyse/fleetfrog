import { Effect, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { PurgeReceipt } from "@fleetfrog/protocol/dashboard/history";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { action, panel } from "./accessStyles.ts";
import { clientAccess } from "./clientAccess.ts";
import { ClientEditor, ClientTask } from "./ClientEditor.ts";

const Receipts = Schema.Array(PurgeReceipt);

const Message = UiSchema.TaggedEnum({
  Denied: {},
  Refreshed: {},
  OpenedClient: { task: Schema.Redacted(ClientTask) },
  ClosedClient: { notice: Schema.String },
  RequestedDownload: {},
  ReceivedReceipts: { receipts: Schema.Redacted(Receipts) },
  DownloadFailed: {},
});
type Message = typeof Message.Type;

const args = { owner: Schema.String, revision: Schema.Int };
const options = { staleTime: "Infinity", idleTimeToLive: 0, error: ClientError } as const;

export class ClientProjects extends Query.Service<ClientProjects>()("SessionAccess/projects", {
  ...options,
  args,
  success: ProjectSnapshot,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("ReadProjects", {}))),
  );
}

export class ClientGrants extends Query.Service<ClientGrants>()("SessionAccess/grants", {
  ...options,
  args,
  success: Schema.Array(ClientGrant),
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("ListGrants", {}))),
  );
}

export class ReadReceipts extends Command.Service<ReadReceipts>()("SessionAccess/receipts", {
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
  "SessionAccess/download",
  { args: { receipts: Schema.Redacted(Receipts) } },
  ({ receipts }) =>
    HtmlFiles.download(
      new File([JSON.stringify(Redacted.value(receipts), null, 2)], "purges.json", {
        type: "application/json",
      }),
    ).pipe(Effect.as(Component.noop)),
);

export const heading = Html.ref("Session access", "h1");
export const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

function checkAccess(result: AsyncResult.AsyncResult<unknown, ClientError>) {
  return Option.exists(AsyncResult.error(result), (error) => error._tag === "Denied")
    ? Message.Denied()
    : undefined;
}

function settled<A>(query: AsyncResult.AsyncResult<A, ClientError>) {
  return AsyncResult.isSuccess(query) && !query.waiting ? query.value : null;
}

export const SessionAccess = Html.component({
  name: "SessionAccess",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    client: Schema.NullOr(Schema.Redacted(ClientTask)),
    denied: Schema.Boolean,
    downloadFailed: Schema.Boolean,
    notice: Schema.String,
    revision: Schema.Int,
  }),
  message: Message,
  restore: false,
  queries: {
    projects: {
      query: ClientProjects,
      args: ({ model, props }) =>
        model.denied ? undefined : { owner: props.owner, revision: model.revision },
      onChange: checkAccess,
    },
    grants: {
      query: ClientGrants,
      args: ({ model, props }) =>
        model.denied || model.client ? undefined : { owner: props.owner, revision: model.revision },
      onChange: checkAccess,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        client: null,
        denied: false,
        downloadFailed: false,
        notice: "",
        revision: 0,
      }).run(focusHeading),
    update: {
      Denied: ($) => $.evolve({ denied: true, client: null, notice: "" }).run(focusHeading),
      Refreshed: ($) =>
        $.evolve({ denied: false, downloadFailed: false, revision: $.model.revision + 1 }).run(
          focusHeading,
        ),
      OpenedClient: ($, { task }) => $.evolve({ client: task, downloadFailed: false, notice: "" }),
      ClosedClient: ($, { notice }) =>
        $.model.client
          ? $.evolve({ client: null, notice, revision: $.model.revision + 1 }).run(focusHeading)
          : $.model,
      RequestedDownload: ($) =>
        $.evolve({ downloadFailed: false, notice: "" }).run(
          ReadReceipts.make({ owner: $.props.owner }),
        ),
      ReceivedReceipts: ($, { receipts }) => {
        if ($.model.client || $.model.denied) {
          return $.model;
        }

        return Redacted.value(receipts).length === 0
          ? $.evolve({ notice: "There were no deletion receipts to download." })
          : $.run(download.make({ receipts }));
      },
      DownloadFailed: ($) =>
        $.model.client || $.model.denied ? $.model : $.evolve({ downloadFailed: true }),
    },
    view: (h, { client, denied, downloadFailed, notice }) => {
      const { projects, grants } = h.queries;
      const data = settled(projects);
      const clients = settled(grants);
      const loading = !denied && (projects.waiting || grants.waiting);
      const downloading = h.isRunning(ReadReceipts);
      const button = h.button.class(action);

      const retry = (message: string) =>
        h.div
          .class("space-y-2")
          .children(
            h.p.attr("role", "alert").children(message),
            h.button.class(action).on("click", Message.Refreshed()).children("Try again"),
          );

      const content = () => {
        if (denied) {
          return retry(
            "The hub refused this request. Check your account and permissions, then try again.",
          );
        }

        if (client) {
          return ClientEditor(h, {
            props: { owner: h.props.owner, task: Redacted.value(client), data },
            onEmit: {
              Closed: ({ notice: closed }) => Message.ClosedClient({ notice: closed }),
              Denied: () => Message.Denied(),
            },
            fallback: () =>
              h.div.class("space-y-2").children(
                h.p
                  .attr("role", "alert")
                  .children("Couldn’t show this client. Check its access before trying again."),
                h.button
                  .class(action)
                  .on("click", Message.ClosedClient({ notice: "" }))
                  .children("Back to clients"),
              ),
          });
        }

        return h.div
          .class("space-y-4")
          .children(
            clients
              ? clientAccess(h, clients, data, (task) => Message.OpenedClient({ task }))
              : AsyncResult.isFailure(grants) &&
                  retry("Couldn’t load client access. Check your connection and try again."),
            h.section
              .class(panel + " space-y-2")
              .children(
                h.h2.class("font-semibold").children("Deletion receipts"),
                h.p
                  .class("max-w-prose")
                  .children(
                    "Keep the owner and FleetFrog session IDs outside the backup. Merge the receipts with earlier entries in purges.json before restoring a backup.",
                  ),
                downloadFailed &&
                  h.p
                    .attr("role", "alert")
                    .children(
                      "Couldn’t download deletion receipts. Check your connection and try again.",
                    ),
                (downloading
                  ? button.attr("aria-disabled", "true")
                  : button.on("click", Message.RequestedDownload())
                ).children("Download purges.json", downloading && "…"),
              ),
          );
      };

      return h.div.class("text-sm wrap-anywhere").children(
        h.div
          .class(
            "flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2 sm:px-8",
          )
          .children(
            h.h1
              .class("scroll-mt-56 text-base font-semibold lg:scroll-mt-20")
              .ref(heading)
              .attr("tabindex", "-1")
              .children(client ? "Client access" : "Access and deletions"),
          ),
        h.div.class("mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-8").children(
          h.div
            .class("empty:sr-only")
            .attr("role", "status")
            .children(loading ? "Loading access…" : notice),
          !denied &&
            !client &&
            AsyncResult.isFailure(projects) &&
            retry("Couldn’t load project names. You can still manage access."),
          content(),
        ),
      );
    },
  })
  .pipe(Component.provide([ReadReceipts.layer, ClientProjects.layer, ClientGrants.layer]));
