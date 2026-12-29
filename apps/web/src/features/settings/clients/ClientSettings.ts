import { Effect, Option, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { PanelLoading, settingsLoadingMark } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";

import { LoadFailed } from "../../overview/LoadFailed.ts";
import { LiveProjects, reopenRefused } from "../../projects/projectCommands.ts";
import { action } from "./accessStyles.ts";
import { ClientEditor, ClientResult, ClientTask } from "./ClientEditor.ts";
import { clientList } from "./clientList.ts";
import { connectClient } from "./connectClient.ts";

const Message = UiSchema.TaggedEnum({
  Denied: {},
  Retried: {},
  OpenedClient: { task: Schema.Redacted(ClientTask) },
  ClosedClient: { result: Schema.NullOr(ClientResult) },
});

class ClientGrants extends Query.Service<ClientGrants>()("Clients/grants", {
  ...pushed,
  idleTimeToLive: 0,
  args: { owner: Schema.String },
  error: ClientError,
  success: Schema.Array(ClientGrant),
  reactivityKeys: () => ["clients"],
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("ListGrants", {}))),
  );
}

const refreshClients = Command.make("Clients/refresh", {}, () =>
  ClientGrants.invalidate().pipe(Effect.as(Component.noop)),
);

const clientAccess = notice("client-access");
const heading = Html.ref("Clients", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

function isDenied(result: AsyncResult.AsyncResult<unknown, ClientError>) {
  return Option.exists(AsyncResult.error(result), (error) => error._tag === "Denied");
}

export const ClientSettings = Html.component({
  name: "ClientSettings",
  props: Schema.Struct({ owner: Schema.String, admin: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Struct({
    client: Schema.NullOr(Schema.Redacted(ClientTask)),
    lastResult: Schema.String,
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    projects: {
      query: LiveProjects,
      args: ({ props }) => ({ owner: props.owner }),
      onChange: (result) => (isDenied(result) ? Message.Denied() : undefined),
    },
    grants: {
      query: ClientGrants,
      args: ({ props }) => ({ owner: props.owner }),
    },
  },
})
  .make({
    init: () => ({ client: null, lastResult: "" }),
    update: {
      Denied: ($) => ($.model.client ? $.evolve({ client: null }).run(focusHeading) : $.model),
      Retried: ($) => $.run(refreshClients.make({}), ...reopenRefused($.queries.projects)),
      OpenedClient: ($, { task }) =>
        $.evolve({ client: task, lastResult: "" }).send(ToastProvider, clientAccess.cleared),
      ClosedClient: ($, { result }) =>
        $.model.client
          ? $.evolve({
              client: null,
              lastResult: result?.title ?? "",
            })
              .send(
                ToastProvider,
                result ? clientAccess[result.kind](result.title) : clientAccess.cleared,
              )
              .run(
                ...(result ? [refreshClients.make({})] : []),
                ...(Redacted.value($.model.client)._tag === "Revoke" && result
                  ? [focusHeading]
                  : []),
              )
          : $.model,
    },
    view: (h, { client, lastResult }) => {
      const { origin } = window.location;
      const { projects, grants } = h.queries;
      const denied = isDenied(projects) || isDenied(grants);
      const data = AsyncResult.isSuccess(projects) ? projects.value : null;
      const namesUnavailable = data === null && !AsyncResult.isInitial(projects);
      const clients = AsyncResult.isSuccess(grants) ? grants.value : null;

      const loading =
        !denied &&
        !client &&
        !AsyncResult.isFailure(grants) &&
        (AsyncResult.isInitial(projects) || AsyncResult.isInitial(grants));

      const retry = (message: string) =>
        LoadFailed(h, {
          key: "failure",
          props: { message, waiting: projects.waiting || grants.waiting },
          onEmit: () => Message.Retried(),
        });

      const content = () => {
        if (loading) {
          return namesUnavailable
            ? PanelLoading(h, "Loading client access…")
            : settingsLoadingMark(h, "Hub");
        }

        if (denied) {
          return retry(
            "The hub refused this request. Check your account and permissions, then try again.",
          );
        }

        const open = (task: ClientTask) => Message.OpenedClient({ task: Redacted.make(task) });

        return [
          AsyncResult.isFailure(grants) &&
            retry("Couldn’t load your clients. Check your connection and try again."),
          clients !== null &&
            clients.length > 0 &&
            clientList(h, {
              grants: clients,
              data,
              lastResult,
              onOpen: (task) => Message.OpenedClient({ task }),
            }),
          connectClient(h, {
            address: origin + mcpPath,
            onCreateToken: () => open({ _tag: "Connect", id: SecureRandom.uuidV4Unsafe() }),
          }),
          client &&
            ClientEditor(h, {
              props: {
                admin: h.props.admin === true,
                owner: h.props.owner,
                origin,
                task: Redacted.value(client),
                data,
              },
              onEmit: {
                Closed: ({ result }) => Message.ClosedClient({ result }),
                Denied: () => Message.Denied(),
              },
              fallback: () =>
                h.div.class("space-y-2").children(
                  h.p
                    .attr("role", "alert")
                    .children("Couldn’t show this client. Check its access before trying again."),
                  h.button
                    .class(action)
                    .on("click", Message.ClosedClient({ result: null }))
                    .children("Back to clients"),
                ),
            }),
        ];
      };

      return SidebarPage(h, {
        title: "Clients",
        heading,
        content: [
          h.div
            .class("space-y-8 text-sm wrap-anywhere max-xs:wrap-break-word")
            .children(
              !denied &&
                namesUnavailable &&
                h.p
                  .attr("role", "alert")
                  .children("Couldn’t load project names. You can still manage access."),
              content(),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveProjects.layer, ClientGrants.layer]));
