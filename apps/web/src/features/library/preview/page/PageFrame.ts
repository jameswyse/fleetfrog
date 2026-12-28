import { Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AppWindow } from "lucide";

import { Reload } from "#/app/reload.ts";
import { Button } from "#/ui/Button.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { PageScripts, pageSandbox, PageTarget } from "@fleetfrog/protocol/library/savedPage";

import { tallestReading } from "../measureHeight.ts";
import { previewNotice } from "../previewNotice.ts";
import { previewAdvice, PreviewPlace } from "../previewPlace.ts";
import { watchFrame } from "./watchFrame.ts";

const Failure = Schema.Literals(["Conflict", "Full", "Failed", "Unconfirmed"]);

const warnings = {
  Conflict: "This page changed elsewhere. Your change wasn’t saved. Load the latest and try again.",
  Unconfirmed: "There’s a newer copy of this page. Check what was saved before trying again.",
  Full: "This page has run out of space. Your change wasn’t saved.",
  Failed: "Couldn’t confirm a save. Reload the page to check your changes.",
};

const Message = UiSchema.TaggedEnum({
  Loaded: {},
  Opened: {},
  Blocked: {},
  Reopened: {},
  Unsaved: { failure: Failure },
  RequestedReload: {},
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
    failure: Schema.NullOr(Failure),
    fromPreviousPage: Schema.Boolean,
    state: Schema.Literals(["Loading", "Shown", "Left", "Refused"]),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ state: "Loading", failure: null, fromPreviousPage: false }),
  update: {
    Loaded: ($) =>
      $.model.state === "Loading"
        ? $.evolve({ state: "Shown" }).emit(Events.Measured({ height: tallestReading }))
        : $.model,
    Opened: ($) => $.evolve({ fromPreviousPage: $.model.failure !== null }),
    Blocked: ($) => $.evolve({ state: $.model.state === "Loading" ? "Refused" : "Left" }),
    Unsaved: ($, { failure }) => {
      const previous = $.model.fromPreviousPage ? null : $.model.failure;

      if (previous === "Conflict" || previous === "Unconfirmed") {
        return $.model;
      }

      return $.evolve({
        failure: previous !== null && failure === "Conflict" ? "Unconfirmed" : failure,
        fromPreviousPage: false,
      });
    },
    RequestedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
    Reopened: ($) => $.evolve({ state: "Loading", failure: null, fromPreviousPage: false }),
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
              Mount.map((result) => {
                if (result === "Blocked" || result === "Opened") {
                  return Message[result]();
                }

                return Message.Unsaved({ failure: result });
              }),
            ),
          )
          .class(
            "block min-h-0 w-full flex-1 bg-[Canvas]" + (state === "Loading" ? " invisible" : ""),
          ),
        failure &&
          h.div
            .class(
              "flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-2 text-sm text-ink",
            )
            .children(
              h.p.attr("role", "alert").class("flex-1 basis-60").children(warnings[failure]),
              (failure === "Conflict" || failure === "Unconfirmed") &&
                Button(h, { onPress: Message.RequestedReload() }).children("Load latest"),
            ),
      );
  },
});
