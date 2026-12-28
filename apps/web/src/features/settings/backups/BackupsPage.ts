import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { BackupStatus } from "@fleetfrog/protocol/domain/backup";

import { unreadSettings } from "../unreadSettings.ts";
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
          unreadSettings(h, read, h.queries.fleet),
          read?._tag === "Ready" &&
            RecentBackups(h, { key: "recent", props: { status: read.value } }),
          read?._tag === "Ready" &&
            (read.value.settings !== null || read.value.mounted !== undefined) &&
            BucketForm(h, {
              key: "settings",
              props: {
                saved: read.value.settings,
                part: "Schedule",
                ...(read.value.mounted && { policy: read.value.mounted.policy }),
              },
            }),
          read?._tag === "Ready" &&
            BackupEncryption(h, { key: "encryption", props: { encrypted: read.value.encrypted } }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveBackups.layer));
