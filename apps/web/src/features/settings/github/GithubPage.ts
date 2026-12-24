import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { GithubStatus } from "@fleetfrog/protocol/domain/github";

import { GithubConnection } from "./GithubConnection.ts";
import { TokenForm } from "./TokenForm.ts";

class LiveGithub extends Query.StreamService<LiveGithub>()("web/LiveGithub", {
  args: {},
  success: watchResult(Schema.NullOr(GithubStatus)),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchGithub())),
  );
}

export const GithubPage = Html.component({
  name: "GithubPage",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery, github: { query: LiveGithub, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const github = h.queries.github;
      const read = AsyncResult.isSuccess(github) ? github.value : null;

      return SidebarPage(h, {
        title: "GitHub",
        content: [
          read === null && waitingForHub(h, h.queries.fleet, "settings"),
          read?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(read.message),
          read?._tag === "Ready" &&
            read.value !== null &&
            GithubConnection(h, { key: "connection", props: { status: read.value } }),
          read?._tag === "Ready" &&
            TokenForm(h, { key: "token", props: { connected: read.value !== null } }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveGithub.layer));
