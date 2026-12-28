import { Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AppWindow } from "lucide";

import { Button } from "#/ui/Button.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { PageScripts, pageSandbox, PageTarget } from "@fleetfrog/protocol/library/savedPage";

import { tallestReading } from "../measureHeight.ts";
import { previewNotice } from "../previewNotice.ts";
import { previewAdvice, PreviewPlace } from "../previewPlace.ts";
import { watchFrame } from "./watchFrame.ts";

const Message = UiSchema.TaggedEnum({
  Loaded: {},
  Blocked: {},
  Reopened: {},
  Unsaved: { full: Schema.Boolean },
});

const Events = UiSchema.TaggedEnum({ Measured: { height: Schema.Finite } });

export const PageFrame = Html.component({
  name: "PageFrame",
  props: Schema.Struct({
    address: Schema.String,
    scripts: PageScripts,
    storage: Schema.NullOr(PageTarget),
    title: Schema.String,
    fileName: Schema.String,
    place: PreviewPlace,
  }),
  model: Schema.Struct({
    failure: Schema.NullOr(Schema.String),
    state: Schema.Literals(["Loading", "Shown", "Left", "Refused"]),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ state: "Loading", failure: null }),
  update: {
    Loaded: ($) =>
      $.model.state === "Loading"
        ? $.evolve({ state: "Shown" }).emit(Events.Measured({ height: tallestReading }))
        : $.model,
    Blocked: ($) => $.evolve({ state: $.model.state === "Loading" ? "Refused" : "Left" }),
    Unsaved: ($, { full }) =>
      $.evolve({
        failure: full
          ? "This page has run out of space. Your change wasn’t saved."
          : "Couldn’t save your changes. Reload the page and try again.",
      }),
    Reopened: ($) => $.evolve({ state: "Loading", failure: null }),
  },
  view: (h, { state, failure }) => {
    const { address, scripts, title, fileName, place } = h.props;

    if (state === "Refused") {
      return previewNotice(
        h,
        AppWindow,
        fileName,
        `This page couldn’t be shown. ${previewAdvice[place].open}`,
      );
    }

    if (state === "Left") {
      return previewNotice(
        h,
        AppWindow,
        "That link can’t open here",
        "A saved page can only open the files saved with it.",
        Button(h, { onPress: Message.Reopened() }).children("Back to the page"),
      );
    }

    return h.div
      .key("page")
      .class("relative flex size-full flex-col")
      .children(
        state === "Loading" && paneLoadingMark(h, "Hub", "absolute inset-0"),
        h.iframe
          .key("frame")
          .attrs({
            src: address,
            sandbox: pageSandbox(scripts),
            allow: "picture-in-picture 'none'",
            referrerpolicy: "no-referrer",
            title,
          })
          .on("load", Message.Loaded())
          .onMount(
            watchFrame({ storage: h.props.storage }).pipe(
              Mount.map((result) =>
                result === "Blocked"
                  ? Message.Blocked()
                  : Message.Unsaved({ full: result === "Full" }),
              ),
            ),
          )
          .class(
            "block min-h-0 w-full flex-1 bg-[Canvas]" + (state === "Loading" ? " invisible" : ""),
          ),
        failure &&
          h.p
            .attr("role", "alert")
            .class("shrink-0 border-t border-line bg-surface px-4 py-2 text-sm text-ink")
            .children(failure),
      );
  },
});
