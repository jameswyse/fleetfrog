import { Layer, Schema, Stream } from "effect";
import { Component, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";
import { CircleAlert, Link2 } from "lucide";

import { previewLoading, previewNotice } from "../library/preview/previewNotice.ts";
import { ChatHost, HostUpdate } from "./ChatHost.ts";
import { FillScreen, ItemViewer, OpenFiles, SetHeight } from "./ItemViewer.ts";
import { openInFleetFrog } from "./openInFleetFrog.ts";
import { readResult, Shown } from "./shownResult.ts";

const hostUpdates = Subscription.make(
  "host",
  Stream.unwrap(ChatHost.useSync(({ updates }) => updates)),
);

export const ChatViewer = Html.component({
  name: "ChatViewer",
  model: Schema.Struct({
    shown: Schema.NullOr(Shown),
    tool: Schema.NullOr(Schema.String),
    filled: Schema.Boolean,
    canFill: Schema.Boolean,
  }),
  message: HostUpdate,
})
  .make({
    init: () => ({ shown: null, tool: null, filled: false, canFill: false }),
    update: {
      ChangedHost: ($, { tool, filled, canFill }) => $.evolve({ tool, filled, canFill }),
      GaveResult: ($, { result }) => $.evolve({ shown: readResult(result) }),
      StoppedTool: ($) => $.evolve({ shown: Shown.Problem({ reason: null }) }),
    },
    subscriptions: () => [hostUpdates],
    view: (h, { shown, tool, filled, canFill }) => {
      switch (shown?._tag) {
        case undefined:
          return h.main
            .key("waiting")
            .class("flex h-full flex-col bg-surface text-sm")
            .children(
              h.div.key("bar").class("h-11 shrink-0 border-b border-line"),
              h.div.key("opening").class("min-h-0 flex-1 bg-canvas").children(previewLoading(h)),
            );
        case "Item":
          return ItemViewer(h, {
            props: { item: shown.item, files: shown.files, tool, filled, canFill },
          });
        case "LinkOnly":
          return h.main
            .key("link")
            .class("h-full overflow-auto bg-canvas text-sm")
            .children(
              previewNotice(
                h,
                Link2,
                shown.title,
                "This item can’t be previewed here.",
                openInFleetFrog(h, shown.link),
              ),
            );
        case "Problem":
          return h.main
            .key("problem")
            .class("h-full overflow-auto bg-canvas text-sm")
            .children(
              previewNotice(
                h,
                CircleAlert,
                "This item can’t be shown",
                shown.reason ?? "Ask for it again in the chat, or find it in FleetFrog.",
              ),
            );

        default: {
          const _exhaustive: never = shown;

          return _exhaustive;
        }
      }
    },
  })
  .pipe(Component.provide(Layer.mergeAll(OpenFiles.layer, FillScreen.layer, SetHeight.layer)));
