import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { DashboardVersion } from "#/rpc/DashboardVersion.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { type LoadingReason, pageLoadingMark, settingsLoadingMark } from "#/ui/Loading.ts";

import { Reload, ReloadUnlessEditing } from "./reload.ts";
import { AppRoute, besideSettingsMenu } from "./routes.ts";

export function firstLoading<M>(h: Html.H<M>, route: AppRoute, reason: LoadingReason) {
  return besideSettingsMenu(route) ? settingsLoadingMark(h, reason) : pageLoadingMark(h, reason);
}

const Message = UiSchema.TaggedEnum({
  RequestedReload: {},
  DashboardReplaced: {},
  HubReturned: {},
});

const hubReturned = Subscription.make(
  "hubReturned",
  Stream.unwrap(
    Effect.map(Hub, ({ fleet }) =>
      fleet.pipe(
        Stream.map(({ status }) => status),
        Stream.dropWhile((status) => status !== "Restarting" && status !== "Reconnecting"),
        Stream.filter((status) => status === "Live"),
        Stream.take(1),
        Stream.map(() => Message.HubReturned()),
      ),
    ),
  ),
);

const CheckDashboardVersion = Command.make("web/CheckDashboardVersion", {}, () =>
  DashboardVersion.invalidate(),
);

export const PageFallback = Html.component({
  name: "PageFallback",
  props: Schema.Struct({
    route: AppRoute,
    status: Schema.Literals(["Initial", "Remembering", "Failure"]),
  }),
  model: Schema.Null,
  message: Message,
  queries: {
    version: {
      query: DashboardVersion,
      args: ({ props }) => (props.status === "Failure" ? {} : undefined),
      onChange: (version) =>
        AsyncResult.isSuccess(version) && version.value === "Replaced"
          ? Message.DashboardReplaced()
          : undefined,
    },
  },
}).make({
  init: ($) =>
    $.props.status === "Failure"
      ? $.set(null).run(CheckDashboardVersion.make({}).pipe(Command.asNoop))
      : null,
  update: {
    RequestedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
    DashboardReplaced: ($) => $.run(ReloadUnlessEditing.make({}).pipe(Command.asNoop)),
    HubReturned: ($) => $.run(ReloadUnlessEditing.make({}).pipe(Command.asNoop)),
  },
  subscriptions: ({ props }) => [
    props.status !== "Failure" && Router.unsettled,
    props.status === "Failure" && hubReturned,
  ],
  view: (h) =>
    h.props.status !== "Failure"
      ? firstLoading(h, h.props.route, h.props.status === "Initial" ? "Page" : "Hub")
      : h.div
          .class("flex flex-1 flex-col items-center justify-center gap-4 px-4 py-10 text-center")
          .children(
            h.p.attr("role", "alert").children("Unable to load this page."),
            Button(h, { onPress: Message.RequestedReload() }).children("Reload dashboard"),
          ),
});
