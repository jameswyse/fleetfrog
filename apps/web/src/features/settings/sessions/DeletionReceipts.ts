import { Effect, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { PurgeReceipt } from "@fleetfrog/protocol/dashboard/history";

import { SettingsRow, SettingsSection } from "../SettingsSection.ts";

const Receipts = Schema.Array(PurgeReceipt);

const Message = UiSchema.TaggedEnum({
  RequestedDownload: {},
  ReceivedReceipts: { receipts: Schema.Redacted(Receipts) },
  DownloadFailed: { message: Schema.String },
});

class ReadReceipts extends Command.Service<ReadReceipts>()("SessionSettings/receipts", {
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
                  Message.DownloadFailed({
                    message:
                      error._tag === "Denied"
                        ? "The hub refused this request. Check which account you’re using."
                        : "Couldn’t download deletion receipts. Check your connection and try again.",
                  }),
              }),
            ),
    ),
  );
}

export const downloadReceipts = Command.make(
  "SessionSettings/download",
  { args: { receipts: Schema.Redacted(Receipts) } },
  ({ receipts }) =>
    HtmlFiles.download(
      new File([JSON.stringify(Redacted.value(receipts), null, 2)], "purges.json", {
        type: "application/json",
      }),
    ).pipe(Effect.as(Component.noop)),
);

export const DeletionReceipts = Html.component({
  name: "DeletionReceipts",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({ notice: Schema.String, failure: Schema.String }),
  message: Message,
  restore: false,
})
  .make({
    init: () => ({ notice: "", failure: "" }),
    update: {
      RequestedDownload: ($) =>
        $.set({ notice: "", failure: "" }).run(ReadReceipts.make({ owner: $.props.owner })),
      ReceivedReceipts: ($, { receipts }) =>
        Redacted.value(receipts).length === 0
          ? $.evolve({ notice: "There are no deletion receipts to download." })
          : $.run(downloadReceipts.make({ receipts })),
      DownloadFailed: ($, { message }) => $.evolve({ failure: message }),
    },
    view: (h, { notice, failure }) => {
      const downloading = h.isRunning(ReadReceipts);

      return SettingsSection(h, {
        title: "Deleted sessions",
        status: h.p
          .attr("role", "status")
          .class("text-sm")
          .children(notice, failure !== "" && h.span.class("text-danger").children(failure)),
        children: [
          SettingsRow(h, {
            title: "Deletion receipts",
            description:
              "A backup can still hold a session you deleted. Keep these receipts outside your backups and merge them into purges.json before you restore one, so the hub deletes those sessions again.",
            control: Button(h, {
              disabled: downloading,
              focusableWhenDisabled: true,
              onPress: Message.RequestedDownload(),
            }).children(downloading && Spinner(h), "Download purges.json"),
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(ReadReceipts.layer));
