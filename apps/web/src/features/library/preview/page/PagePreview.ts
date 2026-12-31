import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AppWindow } from "lucide";

import { openInLibrary, previewFailure, previewLoading, previewNotice } from "../previewNotice.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { OpenPage } from "./OpenPage.ts";
import { PageFrame } from "./PageFrame.ts";
import { scriptsNote } from "./scriptsNote.ts";

const Message = UiSchema.TaggedEnum({
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

export const PagePreview = Html.component({
  name: "PagePreview",
  props: Schema.Struct({
    source: Schema.String,
    title: Schema.String,
    fileName: Schema.String,
    place: PreviewPlace,
    standaloneFrom: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
  queries: {
    page: {
      query: OpenPage,
      args: ({ props: { source } }) => ({ source }),
      onChange: (page) => (AsyncResult.isFailure(page) ? Message.Failed() : undefined),
    },
  },
})
  .make({
    init: () => null,
    update: {
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h) => {
      const { source, title, fileName, place, standaloneFrom } = h.props;
      const { page } = h.queries;

      if (AsyncResult.isFailure(page)) {
        return previewFailure(h, { retrying: page.waiting, retry: Message.Retried() });
      }

      if (!AsyncResult.isSuccess(page)) {
        return previewLoading(h);
      }

      if (page.value._tag === "NeedsHttps") {
        return previewNotice(
          h,
          AppWindow,
          fileName,
          "Web pages only open when FleetFrog’s address starts with https. You can still read the source.",
          standaloneFrom ? openInLibrary(h, standaloneFrom) : null,
        );
      }

      const { address, scripts } = page.value;
      const resolved = source.startsWith("/") ? address : new URL(address, source).href;

      return h.div.class("flex size-full flex-col").children(
        h.div
          .key("page")
          .class("min-h-0 flex-1 overflow-auto")
          .children(
            PageFrame(h, {
              key: `${resolved} ${scripts}`,
              props: {
                address: resolved,
                scripts,
                title,
                fileName,
                place,
                storage:
                  place === "dashboard" && scripts === "on" ? (page.value.storage ?? null) : null,
              },
              onEmit: { Measured: ({ height }) => Message.Measured({ height }) },
            }),
          ),
        place === "chat" &&
          scripts === "off" &&
          scriptsNote(h, "Scripts don’t run in chats. Open this page in FleetFrog to use them."),
      );
    },
  })
  .pipe(Component.provide(OpenPage.layer));
