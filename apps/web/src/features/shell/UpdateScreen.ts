import { Effect, Schedule, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { reload, wouldLoseWork } from "#/app/reload.ts";
import { keepPlace } from "#/app/scrollPlace.ts";
import { HubState } from "#/rpc/Hub.ts";
import { ServedDashboard } from "#/rpc/ServedDashboard.ts";
import { Button } from "#/ui/Button.ts";
import { DialogFrame } from "#/ui/DialogFrame.ts";
import { IsTyping, updateScreen } from "#/ui/isEditing.ts";
import {
  longWaitMillis,
  mayTakeMinutes,
  takingLong,
} from "@fleetfrog/protocol/dashboard/waitingScreen";

import { HoppingFrog } from "./HoppingFrog.ts";

const quickRestart = "3 seconds";

const Message = UiSchema.TaggedEnum({
  OutlastedQuickRestart: {},
  TookLong: {},
  RequestedPage: {},
  HubReturned: {},
  KeptPage: {},
});

export class OpenServedVersion extends Command.Service<OpenServedVersion>()(
  "web/OpenServedVersion",
  { args: {}, success: Message },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      ServedDashboard,
      ({ isReplaced }) =>
        () =>
          Effect.gen(function* () {
            if ((yield* isReplaced) && !(yield* wouldLoseWork)) {
              yield* keepPlace;
              reload();

              return yield* Effect.never;
            }

            return Message.KeptPage();
          }),
    ),
  );
}

const outlastedQuickRestart = Subscription.make(
  "outlastedQuickRestart",
  Stream.fromEffect(
    IsTyping.pipe(
      Effect.map((isTyping) => isTyping()),
      Effect.repeat({ while: (typing) => typing, schedule: Schedule.spaced("1 second") }),
      Effect.delay(quickRestart),
      Effect.as(Message.OutlastedQuickRestart()),
    ),
  ),
);

const tookLong = Subscription.make(
  "tookLong",
  Stream.fromEffect(Effect.succeed(Message.TookLong()).pipe(Effect.delay(longWaitMillis))),
);

const hubReturned = Subscription.make("hubReturned", Stream.make(Message.HubReturned()));

const descriptionId = "update-screen-description";

export const UpdateScreen = Html.component({
  name: "UpdateScreen",
  props: Schema.Struct({ status: HubState.fields.status }),
  model: Schema.Struct({
    screen: Schema.Literals(["waiting", "shown", "dismissed"]),
    long: Schema.Boolean,
  }),
  message: Message,
})
  .make({
    init: () => ({ screen: "waiting", long: false }),
    update: {
      OutlastedQuickRestart: ($) => $.set({ screen: "shown", long: false }),
      TookLong: ($) => $.evolve({ long: true }),
      RequestedPage: ($) => $.evolve({ screen: "dismissed" }),
      HubReturned: ($) =>
        $.model.screen === "shown"
          ? $.run(OpenServedVersion.make({}))
          : $.evolve({ screen: "waiting" }),
      KeptPage: ($) =>
        $.props.status === "Restarting" ? $.model : $.evolve({ screen: "waiting" }),
    },
    subscriptions: ({ props: { status }, model: { screen, long } }) => [
      status === "Restarting" && screen === "waiting" && outlastedQuickRestart,
      status === "Restarting" && screen === "shown" && !long && tookLong,
      (status === "Live" || status === "Outdated") && screen !== "waiting" && hubReturned,
    ],
    view: (h, { screen, long }) =>
      DialogFrame(h, {
        key: "update-screen",
        open: screen === "shown",
        onClose: Message.RequestedPage(),
        closesOnPressOutside: false,
        describedBy: descriptionId,
        backdropClass: "bg-transparent",
        className:
          "grid h-dvh w-full place-items-center overflow-x-hidden overflow-y-auto overscroll-contain bg-canvas! p-6 text-center shadow-none! transition-opacity duration-300 ease-out data-ending-style:duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0",
        popupAttrs: { [updateScreen]: "" },
        content: (p) => [
          h.div.children(
            HoppingFrog(h),
            p
              .initialFocus(
                p.title(
                  h.h1
                    .attr("tabindex", "-1")
                    .class("mt-14 text-2xl font-semibold tracking-tight outline-none"),
                ),
              )
              .children("FleetFrog is restarting"),
            h.p
              .attrs({ id: descriptionId, role: "status" })
              .class("mt-1.5 text-balance text-ink-muted")
              .children(long ? takingLong : mayTakeMinutes),
            Button(h, {
              tone: "quiet",
              className: "mt-6 pointer-coarse:min-h-11",
              onPress: Message.RequestedPage(),
            }).children("Show the page"),
          ),
        ],
      }),
  })
  .pipe(Component.provide(OpenServedVersion.layer));
