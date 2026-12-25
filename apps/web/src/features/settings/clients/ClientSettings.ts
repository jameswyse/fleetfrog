import { Option, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { PanelLoading, settingsLoadingMark } from "#/ui/Loading.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { action } from "./accessStyles.ts";
import { ClientEditor, ClientTask } from "./ClientEditor.ts";
import { clientList } from "./clientList.ts";
import { connectClient } from "./connectClient.ts";

const Message = UiSchema.TaggedEnum({
  Denied: {},
  Refreshed: {},
  OpenedClient: { task: Schema.Redacted(ClientTask) },
  ClosedClient: { notice: Schema.String },
});

const args = { owner: Schema.String, revision: Schema.Int };
const options = { staleTime: "Infinity", idleTimeToLive: 0, error: ClientError } as const;

class ClientProjects extends Query.Service<ClientProjects>()("Clients/projects", {
  ...options,
  args,
  success: ProjectSnapshot,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("ReadProjects", {}))),
  );
}

class ClientGrants extends Query.Service<ClientGrants>()("Clients/grants", {
  ...options,
  ...pushed,
  args,
  success: Schema.Array(ClientGrant),
  reactivityKeys: () => ["clients"],
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("ListGrants", {}))),
  );
}

const heading = Html.ref("Clients", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

function checkAccess(result: AsyncResult.AsyncResult<unknown, ClientError>) {
  return Option.exists(AsyncResult.error(result), (error) => error._tag === "Denied")
    ? Message.Denied()
    : undefined;
}

function settled<A>(query: AsyncResult.AsyncResult<A, ClientError>) {
  return AsyncResult.isSuccess(query) && !query.waiting ? query.value : null;
}

export const ClientSettings = Html.component({
  name: "ClientSettings",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    client: Schema.NullOr(Schema.Redacted(ClientTask)),
    denied: Schema.Boolean,
    notice: Schema.String,
    revision: Schema.Int,
  }),
  message: Message,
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
    init: () => ({ client: null, denied: false, notice: "", revision: 0 }),
    update: {
      Denied: ($) => $.evolve({ denied: true, client: null, notice: "" }).run(focusHeading),
      Refreshed: ($) =>
        $.evolve({ denied: false, revision: $.model.revision + 1 }).run(focusHeading),
      OpenedClient: ($, { task }) => $.evolve({ client: task, notice: "" }),
      ClosedClient: ($, { notice }) =>
        $.model.client
          ? $.evolve({ client: null, notice, revision: $.model.revision + 1 }).run(focusHeading)
          : $.model,
    },
    view: (h, { client, denied, notice }) => {
      const { origin } = window.location;
      const { projects, grants } = h.queries;
      const data = settled(projects);
      const clients = AsyncResult.isSuccess(grants) ? grants.value : null;

      const loading =
        !denied &&
        !client &&
        !AsyncResult.isFailure(grants) &&
        (AsyncResult.isInitial(projects) || AsyncResult.isInitial(grants));

      const retry = (message: string) =>
        h.div
          .class("space-y-2")
          .children(
            h.p.attr("role", "alert").children(message),
            h.button.class(action).on("click", Message.Refreshed()).children("Try again"),
          );

      const content = () => {
        if (loading) {
          return AsyncResult.isFailure(projects)
            ? PanelLoading(h, "Loading client access…")
            : settingsLoadingMark(h);
        }

        if (denied) {
          return retry(
            "The hub refused this request. Check your account and permissions, then try again.",
          );
        }

        if (client) {
          return ClientEditor(h, {
            props: { owner: h.props.owner, origin, task: Redacted.value(client), data },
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

        const open = (task: ClientTask) => Message.OpenedClient({ task: Redacted.make(task) });

        return [
          AsyncResult.isFailure(grants) &&
            retry("Couldn’t load your clients. Check your connection and try again."),
          clients !== null &&
            clients.length > 0 &&
            clientList(h, {
              grants: clients,
              data,
              notice,
              onOpen: (task) => Message.OpenedClient({ task }),
            }),
          connectClient(h, {
            address: origin + mcpPath,
            onCreateToken: () => open({ _tag: "Connect", id: SecureRandom.uuidV4Unsafe() }),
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
              h.div.class("empty:sr-only").attr("role", "status").children(notice),
              !denied &&
                !client &&
                AsyncResult.isFailure(projects) &&
                retry("Couldn’t load project names. You can still manage access."),
              content(),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide([ClientProjects.layer, ClientGrants.layer]));
