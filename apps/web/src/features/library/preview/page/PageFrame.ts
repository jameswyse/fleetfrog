import { Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AppWindow } from "lucide";

import { Button } from "#/ui/Button.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { PageScripts, pageSandbox } from "@fleetfrog/protocol/library/savedPage";

import { tallestReading } from "../measureHeight.ts";
import { previewNotice } from "../previewNotice.ts";
import { previewAdvice, PreviewPlace } from "../previewPlace.ts";
import { watchFrame } from "./watchFrame.ts";

const Message = UiSchema.TaggedEnum({ Loaded: {}, Blocked: {}, Reopened: {} });
const Events = UiSchema.TaggedEnum({ Measured: { height: Schema.Finite } });

export const PageFrame = Html.component({
  name: "PageFrame",
  props: Schema.Struct({
    address: Schema.String,
    scripts: PageScripts,
    title: Schema.String,
    fileName: Schema.String,
    place: PreviewPlace,
  }),
  model: Schema.Struct({ state: Schema.Literals(["Loading", "Shown", "Left", "Refused"]) }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ state: "Loading" }),
  update: {
    Loaded: ($) =>
      $.model.state === "Loading"
        ? $.evolve({ state: "Shown" }).emit(Events.Measured({ height: tallestReading }))
        : $.model,
    Blocked: ($) => $.evolve({ state: $.model.state === "Loading" ? "Refused" : "Left" }),
    Reopened: ($) => $.evolve({ state: "Loading" }),
  },
  view: (h, { state }) => {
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
      .class("relative size-full")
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
          .onMount(watchFrame().pipe(Mount.map(() => Message.Blocked())))
          .class("block size-full bg-[Canvas]" + (state === "Loading" ? " invisible" : "")),
      );
  },
});
