import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { BackupStatus } from "@fleetfrog/protocol/domain/backup";

import { BackupEncryption } from "./BackupEncryption.ts";
import { BucketForm } from "./BucketForm.ts";
import { RecentBackups } from "./RecentBackups.ts";

class LiveBackups extends Query.StreamService<LiveBackups>()("web/LiveBackups", {
  args: {},
  success: watchResult(BackupStatus),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchBackups())),
  );
}

export const BackupsPage = Html.component({
  name: "BackupsPage",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery, backups: { query: LiveBackups, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const backups = h.queries.backups;
      const read = AsyncResult.isSuccess(backups) ? backups.value : null;

      return SidebarPage(h, {
        title: "Backups",
        content: [
          read === null && waitingForHub(h, h.queries.fleet, "settings"),
          read?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(read.message),
          read?._tag === "Ready" &&
            read.value.settings !== null &&
            RecentBackups(h, { key: "recent", props: { status: read.value } }),
          read?._tag === "Ready" &&
            BucketForm(h, {
              key: "settings",
              props: {
                saved: read.value.settings,
                part: read.value.settings === null ? "All" : "Schedule",
                lastBytes: read.value.finished?.bytes ?? null,
              },
            }),
          read?._tag === "Ready" &&
            BackupEncryption(h, { key: "encryption", props: { encrypted: read.value.encrypted } }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveBackups.layer));
